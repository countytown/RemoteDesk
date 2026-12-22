import Foundation

@main struct ProfileCheck {
    static func main() throws {
        umask(0o077)
        let fm = FileManager.default
        let temp = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = temp.appendingPathComponent("config.json")
        defer { try? fm.removeItem(at: temp) }
        let initial = try ConnectionProfile.load(from:file)
        precondition(initial == nil)
        for bad in ["", "-oProxyCommand", "user@host", "host\n", "demo;test", "example test"] {
            precondition((try? ConnectionProfile(["sshAlias":bad])) == nil)
        }
        precondition((try? ConnectionProfile(["sshAlias":"demo","password":"invalid"])) == nil)
        precondition((try? ConnectionProfile(["sshAlias":"demo","defaultDirectory":"relative"])) == nil)
        let demo = try ConnectionProfile.load(from:URL(fileURLWithPath:"config.example.json"))!
        try demo.saveNew(to:file)
        let copy = try ConnectionProfile.load(from:file)!
        precondition(copy.sshAlias == demo.sshAlias)
        precondition((try? demo.saveNew(to:file)) == nil)
        let attrs = try fm.attributesOfItem(atPath:file.path)
        precondition((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        print("配置检查通过")
    }
}
