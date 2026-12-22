"""Exercise an actual isolated worker with a tiny CLI simulator and NO model."""
import sys
import unittest
import uuid
import time
from unittest.mock import patch
import subprocess
import tempfile
from pathlib import Path
import chat_worker as api

ECHO = """
import sys,json
def output(**data):print(json.dumps(data),flush=True)
assert json.loads(input())['request']['subtype']=='initialize'
output(type='control_response',response=dict(request_id='init',subtype='success'))
assert json.loads(input())['message']['content']=='测试'
output(type='stream_event',event=dict(delta=dict(type='text_delta',text='临时')))
output(type='control_request',request_id='permit',request=dict(subtype='can_use_tool',tool_name='Edit',input={'old_string':'a','new_string':'b'}))
reply=json.loads(input())['response']
assert reply['request_id']=='permit'
if reply['response']['behavior']=='allow':
    assert reply['response']['updatedInput']==dict(old_string='a',new_string='b')
output(type='assistant',message=dict(content=[dict(type='text',text=reply['response']['behavior'])]))
output(type='result',subtype='success',result='do not duplicate')
"""

class ChatTest(unittest.TestCase):
    def test_model_flags_and_modes(self):
        models = api.model_list([
            dict(value="default", description="Opus 5.6 · test", supportsAutoMode=True,
                 supportedEffortLevels=["low","xhigh","other"]),
            dict(value="haiku", displayName="Haiku"), dict(value="--help")])
        self.assertEqual(set(models), {"","haiku"})
        self.assertEqual(models[""]["name"],"默认 · Opus 5.6")
        self.assertEqual(models[""]["efforts"],["low","xhigh"])
        with patch.dict(api.CATALOG,models,clear=True):
            for mode in api.MODES:
                self.assertEqual(api.turn_options("/","","xhigh",mode,[]),
                                 ["--permission-mode",mode,"--effort","xhigh"])
            for bad in [("haiku","max","manual"),("haiku","","auto"),("","x","plan"),
                        ("--model","","manual"),("","","bypassPermissions")]:
                with self.assertRaises(ValueError):
                    api.turn_options("/",*bad,[])

    def test_file_only_grant(self):
        with tempfile.TemporaryDirectory() as tmp:
            cwd=Path(tmp).resolve()
            note=cwd/"notes.md"
            note.touch()
            (cwd/"link.md").symlink_to(note)
            (cwd/".env").touch()
            for name in ["link.md","../notes.md","*.md",".env","/etc/hosts","missing","",None]:
                self.assertIsNone(api.file_rule(str(cwd),"Edit",name))
            job=api.Turn("id","t","test",str(cwd),"")
            seen=[]
            job.respond=lambda rid,data:seen.append(data)
            for i,tool in enumerate(["Edit","Bash"]):
                job.handle(dict(type="control_request",request_id=str(i),
                                request=dict(subtype="can_use_tool",tool_name=tool,input={"file_path":"notes.md"})))
            ask=dict(op="decision",turn="t",request="0",allow=True,remember=True)
            reply=job.action(ask)
            self.assertIsNone(reply["approval"]["scope"])
            self.assertIn("failure",job.action(ask))
            self.assertIn("failure",job.action(dict(ask,request="1")))
            self.assertEqual(len(seen),1)
            self.assertEqual(seen[0]["updatedPermissions"][0],dict(type="addRules",behavior="allow",
                destination="session",rules=[dict(toolName="Edit",ruleContent="/"+str(note))]))
            grants=[reply["approved"]]
            self.assertEqual(api.turn_options(str(cwd),"","","manual",grants)[-1],"Edit(/"+str(note)+")")
            for dest,mode in [(cwd/"sub","manual"),(cwd,"plan")]:
                with self.assertRaises(ValueError):
                    api.turn_options(str(dest),"","",mode,grants)

    def test_web_grants_and_parallel_approvals(self):
        job=api.Turn("id","t","test","/","")
        replies={}
        job.respond=lambda rid,data:replies.update({rid:data})
        def queue(key,tool,args,**options):
            job.handle(dict(type="control_request",request_id=key, request=dict(
                subtype="can_use_tool",tool_name=tool,input=args,**options)))
        def answer(key, remember=False, allow=True):
            return job.action(dict(op="decision",turn="t",request=key,allow=allow,remember=remember))
        search={"query":"example","mode":"extended"}
        queue("once","WebSearch",search)
        queue("a","WebSearch",search)
        queue("b","WebSearch",{"query":"another"})
        queue("forced","WebSearch",search,suppress_always_allow_rule=True)
        queue("fetch","WebFetch",dict(url="https://Docs.example.org/page"))
        queue("other","WebFetch",dict(url="https://example.org"))
        self.assertEqual(answer("once")["approval"]["matching"],2)
        self.assertNotIn("updatedPermissions", replies["once"])
        result=answer("a",True)
        self.assertEqual(result["approved"],{"tool":"WebSearch"})
        self.assertEqual(replies["a"]["updatedPermissions"],[dict(type="addRules",
            behavior="allow",destination="session",rules=[dict(toolName="WebSearch")])])
        self.assertEqual(replies["b"]["updatedInput"],{"query":"another"})
        self.assertEqual(set(replies),{"once","a","b"})
        self.assertIsNone(result["approval"]["scope"])
        self.assertIn("failure",answer("forced",True))
        answer("forced",False,False)
        self.assertEqual(replies["forced"]["behavior"],"deny")
        result=answer("fetch",True)
        self.assertEqual(result["approved"],{"tool":"WebFetch","domain":"docs.example.org"})
        self.assertEqual(result["approval"]["id"],"other")
        self.assertEqual(replies["fetch"]["updatedPermissions"][0]["rules"],
                         [{"toolName":"WebFetch","ruleContent":"domain:docs.example.org"}])
        self.assertIn("failure",answer("a",True))

    def test_web_rules_are_literal(self):
        for url in ("file:///foo","http://127.0.0.1","http://localhost","https://example.org:43",
                    "https://user" + "@" + "example.org","https://*.example.org",
                    "https://example.org\\" + "@" + "other.org",
                    "https://[::1]","https://foo.local","https://bad.org\n.other.org","https://x.com)"):
            self.assertIsNone(api.web_rule("WebFetch",{"url":url}),url)
        self.assertIsNone(api.web_rule("WebSearch",{"query":""}))
        self.assertIsNone(api.web_rule("mcp__tool__WebSearch",{"query":"example"}))
        allowed=[dict(tool="WebSearch"),dict(tool="WebFetch",domain="docs.example.org")]
        for mode in ("manual","plan","acceptEdits"):
            flags=api.turn_options("/","","",mode,allowed,resume=False)
            self.assertIn("WebSearch",flags)
            self.assertIn("WebFetch(domain:docs.example.org)",flags)
        for mode in ("auto","dontAsk"):
            with self.assertRaises(ValueError):
                api.turn_options("/","","",mode,allowed)
        for rule in (dict(tool="WebFetch"),dict(tool="WebSearch",path="/"),
                     dict(tool="WebSearch",query="demo"),dict(tool="Bash"),
                     dict(tool="WebFetch",domain="x.org) Bash(*)"),dict(tool="WebFetch",domain="*")):
            with self.assertRaises(ValueError):
                api.turn_options("/","","","manual",[rule])
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp).resolve()/"demo.txt"
            path.touch()
            with self.assertRaises(ValueError):
                api.turn_options(str(path.parent),"","","manual",[dict(tool="Read",path=str(path))],resume=False)

    def test_metrics_and_mode_change(self):
        job=api.Turn("id","t","test","/","opus","high","auto")
        job.handle(dict(type="system",subtype="init",model="claude-opus",permissionMode="default"))
        self.assertEqual(job.mode,"manual")
        job.handle(dict(type="assistant",message=dict(model="claude-opus",content=[],
            usage=dict(input_tokens=100,output_tokens=2,cache_read_input_tokens=900,cache_creation_input_tokens=7))))
        job.handle(dict(type="result",subtype="success",usage=dict(input_tokens=250,output_tokens=10),
                        modelUsage={"claude-opus":{"contextWindow":200000}}))
        self.assertEqual(job.summary()["metrics"],dict(actual="claude-opus",context=1009,
            limit=200000, turn=dict(input=250,output=10)))
    def test_stream_reconnect(self):
        real=subprocess.Popen
        def fake(cmd,**kwargs):
            assert cmd[0]=='mock' and '--permission-prompt-tool' in cmd
            return real([sys.executable,'-u','-c',ECHO],**kwargs)
        for intent in ['allow','deny','stop']:
            sid,turn=str(uuid.uuid4()),str(uuid.uuid4())
            with tempfile.TemporaryDirectory(dir='/tmp') as temp,patch.object(api,'CHAT_DIR',Path(temp)),patch.object(subprocess,'Popen',fake):
                def ask(op,**kw):
                    return api.channel(sid,dict(op=op,turn=turn,**kw))
                def status(want):
                    for _ in range(100):
                        data=ask("state")
                        if data["status"]==want:
                            return data
                        time.sleep(.03)
                    self.fail("timeout "+data["status"])
                args=("mock",temp,sid,"测试","",False,turn)
                api.launch_chat(*args)
                try:
                    self.assertEqual(status("approval")["answer"],"临时")
                    self.assertEqual(api.launch_chat(*args)['turn'],turn)
                    self.assertEqual(api.active_chats()[sid]['turn'],turn)
                    with self.assertRaises(ValueError):
                        ask("decision",request="unrelated",allow=True)
                    if intent=="stop":
                        self.assertEqual(ask("stop")["status"],"stopped")
                    else:
                        ask("decision",request="permit",allow=intent=="allow")
                        self.assertEqual(status("done")["answer"],intent)
                finally:
                    if ask('summary')['status'] in ('approval','busy'):
                        ask('stop')
                    ask("release")
                    for _ in range(100):
                        if not (Path(temp)/sid).exists():
                            break
                        time.sleep(.02)

if __name__=='__main__':
    unittest.main()
