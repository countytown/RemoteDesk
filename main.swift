import Cocoa
import WebKit

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var window: NSWindow!
    private var web: WKWebView!
    private var profile: ConnectionProfile?
    private var task: Process?
    private var writer: FileHandle?
    private let writes = DispatchQueue(label: "RemoteDesk.writes")
    private let assets = Bundle.main.resourceURL!
    private var index: URL { assets.appendingPathComponent("index.html") }
    private let allowed = Set(["history","list","browse","input","resize","detach","resume","new","attach","revision","chat","decision","stop","state","capabilities"])

    func applicationDidFinishLaunching(_ notification: Notification) {
        umask(0o077)
        signal(SIGPIPE, SIG_IGN)
        let menu = NSMenu()
        func submenu(_ name: String) -> NSMenu {
            let sub = NSMenu(title: name)
            let top = NSMenuItem()
            menu.addItem(top)
            top.submenu = sub
            return sub
        }
        let app = submenu("RemoteDesk")
        app.addItem(withTitle: "关于 RemoteDesk", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 RemoteDesk", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 RemoteDesk", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("编辑")
        for (title,action,key) in [("撤销","undo:","z"),("重做","redo:","Z"),("剪切","cut:","x"),("复制","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let view = submenu("会话")
        for (i,(title,k)) in [("新建会话","n"),("搜索会话","k"),("切换侧栏","b"),("刷新列表","r")].enumerated() {
            let item = view.addItem(withTitle: title, action: #selector(shortcut(_:)), keyEquivalent:k)
            item.tag = i
            item.target = self
        }
        view.addItem(withTitle:"关闭窗口",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        NSApp.mainMenu = menu
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name:"remoteDesk")
        web = WKWebView(frame: .zero, configuration:config)
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = false
        window = NSWindow(contentRect:NSRect(x:0,y:0,width:1140,height:760),
                          styleMask:[.titled,.closable,.resizable,.miniaturizable,.fullSizeContentView],
                          backing:.buffered, defer:false)
        window.minSize = NSSize(width:720,height:500)
        window.title = "RemoteDesk"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = true
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("RemoteDeskWindow")
        window.isReleasedWhenClosed = false
        web.loadFileURL(index,allowingReadAccessTo:assets)
        #if VERIFY
        var attempts = 0
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { timer in
            attempts += 1
            self.web.evaluateJavaScript("""
              JSON.stringify({
                online: document.body.classList.contains('online'),
                setup: document.querySelector('#sshAlias')?.value === "" && document.querySelector('#dialog').open,
                folders: document.querySelectorAll('#library .group').length,
                sessions: document.querySelectorAll('#library .item').length,
                models: Number(document.querySelector('#model')?.dataset.options || 0),
                usage: document.querySelector('#usage')?.dataset.loaded === 'true',
                controls: document.querySelectorAll('#permission,#model,#effort,#usage').length,
                terminal: !!document.querySelector('#tty .xterm'),
                error: document.querySelector('#warning')?.hidden === false
              })
            """) { value,err in
                if let json = value as? String, let data = json.data(using: .utf8),
                   let counts = try? JSONSerialization.jsonObject(with: data) as? [String:Any],
                   counts["setup"] as? Bool == true || attempts >= 10 {
                    print(json)
                    timer.invalidate()
                    NSApp.terminate(nil)
                } else if attempts >= 11 {
                    print("无法验证页面")
                    NSApp.terminate(nil)
                }
            }
        }
        #else
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        #endif
    }

    @objc private func shortcut(_ sender:NSMenuItem) { deliver(["shortcut":sender.tag]) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification:Notification) { stop() }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let local = navigationAction.request.url?.standardizedFileURL == index.standardizedFileURL
        decisionHandler(local && navigationAction.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }
    private func deliver(_ obj:[String:Any]) {
        web.callAsyncJavaScript("window.receive(event)", arguments:["event":obj], in:nil, in:.page) { _ in }
    }
    private func stop() {
        let p = task
        task = nil
        let w = writer
        writer = nil
        writes.async { try? w?.close() }
        if p?.isRunning == true { p?.terminate() }
    }
    private func send(_ data:Data) {
        guard let w = writer else { return }
        writes.async { try? w.write(contentsOf:data) }
    }
    private func prepareConnection(_ fields: [String:Any]? = nil) {
        #if VERIFY
        deliver(["needsSetup":true])
        #else
        do {
            if let fields {
                guard profile == nil, task == nil else { return }
                let settings = try ConnectionProfile(fields)
                try settings.saveNew()
                profile = settings
            } else if profile == nil {
                profile = try ConnectionProfile.load()
            }
            guard let settings = profile else {
                deliver(["needsSetup":true])
                return
            }
            let local = UserDefaults.standard.dictionary(forKey:settings.preferencesKey) ?? [:]
            deliver(["prefs":local, "profile":["displayName":settings.displayName,
                                              "defaultDirectory":settings.defaultDirectory]])
            connect(settings.sshAlias)
        } catch {
            deliver(["offline":"配置无效或无法保存。请检查应用支持目录中的 RemoteDesk/config.json，已有配置不会被覆盖。"])
        }
        #endif
    }

    private func connect(_ alias: String) {
        stop()
        let p = Process(), input = Pipe(), output = Pipe(), errors = Pipe()
        p.executableURL = URL(fileURLWithPath:"/usr/bin/ssh")
        p.arguments = ["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes",
                       "-o","ForwardAgent=no","-o","ClearAllForwardings=yes","-o","ForwardX11=no",
                       "-o","ConnectTimeout=9","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=2",
                       alias,"exec python3 -u -c 'import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))'"]
        p.standardInput = input
        p.standardOutput = output
        p.standardError = errors
        do {
            var program = try Data(contentsOf:assets.appendingPathComponent("chat_worker.py"))
            program.append(10)
            program.append(try Data(contentsOf:assets.appendingPathComponent("bridge.py")))
            try p.run()
            task = p
            writer = input.fileHandleForWriting
            send(program.base64EncodedData() + Data([10]))
        } catch {
            deliver(["offline":"无法启动系统 SSH，请检查本地安装"])
            return
        }
        DispatchQueue.global().async {
            let raw = errors.fileHandleForReading.readDataToEndOfFile()
            let msg = String(decoding:raw,as:UTF8.self)
            var reason = "SSH 已断开，请检查网络连接"
            if msg.contains("Host key verification failed") { reason = "主机身份校验失败，请先向管理员核对指纹" }
            if msg.contains("Permission denied") { reason = "SSH 认证失败，请检查所选 SSH 别名和认证方式" }
            if msg.contains("Traceback") { reason = "远程会话工具意外退出，请重新连接" }
            DispatchQueue.main.async {
                if self.task === p {
                    self.stop()
                    self.deliver(["offline":reason])
                }
            }
        }
        DispatchQueue.global().async {
            var buffer=Data()
            let stream=output.fileHandleForReading
            while true {
                let part=stream.availableData
                if part.isEmpty { break }
                buffer.append(part)
                while let nl = buffer.firstIndex(of:10) {
                    let line=buffer[..<nl]
                    buffer.removeSubrange(...nl)
                    guard line.starts(with: "HD1:".utf8),
                          let event = try? JSONSerialization.jsonObject(with:Data(line.dropFirst(4))) as? [String:Any]
                    else {continue}
                    DispatchQueue.main.async { if self.task === p { self.deliver(event) } }
                }
            }
        }
    }
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) {
        guard message.frameInfo.isMainFrame, web.url?.standardizedFileURL == index.standardizedFileURL,
              let body=message.body as? [String:Any], let op=body["op"] as? String else {return}
        let defaults=UserDefaults.standard
        switch op {
        case "connect":
            prepareConnection()
        case "setup":
            if let fields=body["profile"] as? [String:Any] {
                prepareConnection(fields)
            }
        case "save":
            if let profile, let prefs=body["prefs"] as? [String:Any], PropertyListSerialization.propertyList(prefs,isValidFor:.binary) {
                defaults.set(prefs,forKey:profile.preferencesKey)
            }
        case "copy":
            if let text=body["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text,forType:.string)
            }
        case "drag":
            if let e=NSApp.currentEvent, e.type == .leftMouseDown {window.performDrag(with:e)}
        case "zoom": window.zoom(nil)
        default:
            guard allowed.contains(op),let id=body["id"] as? Int,
                  let data=try? JSONSerialization.data(withJSONObject:body) else {return}
            guard writer != nil else {deliver(["id":id,"error":"未连接远程主机"]);return}
            send(data+Data([10]))
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
