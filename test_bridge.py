import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import patch
import bridge

class BridgeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "projects"
        self.sid = "00000000-0000-4000-8000-000000000001"
        self.f = self.root / "-sample" / (self.sid + ".jsonl")
        self.f.parent.mkdir(parents=True)
        for p in [patch.object(bridge, "ROOT", self.root), patch.object(bridge,"running",return_value={})]:
            p.start()
            self.addCleanup(p.stop)
        bridge.index.clear()

    def line(self, text, role="user", **kwargs):
        return (json.dumps(dict(type=role,message={"role":role,"content":text},
                                cwd=str(self.base),**kwargs),ensure_ascii=False)+"\n").encode()

    def test_limits_and_last_context(self):
        reset = "2030-01-01"
        limits=bridge.usage_limits({"rate_limits":{"five_hour":None,"seven_day":{"utilization":0,
            "resets_at":reset,"private":"omit"},"other":{"utilization":11}}})
        self.assertEqual(limits,{"seven_day":{"used":0,"reset":reset}})
        def assistant(n,side):
            row=json.loads(self.line("reply","assistant",isSidechain=side))
            row["message"].update(model="opus",usage={"input_tokens":n,"output_tokens":20})
            return (json.dumps(row)+"\n").encode()
        self.f.write_bytes(assistant(40,False)+assistant(80,False)+assistant(110,True))
        bridge.scan()
        self.assertEqual(bridge.history(self.sid,None,None)["metrics"],{"actual":"opus","context":100})
    def test_filters(self):
        self.f.write_bytes(self.line("开头") + self.line("secret",isMeta=True) +
            self.line([{"type":"tool_result","content":"secret"}]) +
            self.line([{"type":"thinking","thinking":"secret"},{"type":"text","text":"你好"}],"assistant")+
            self.line("other", sessionId="bad") + self.line("测试")[:-2])
        self.assertEqual(bridge.scan()["sessions"][0]["title"],"开头")
        h=bridge.history(self.sid,None,None)
        self.assertEqual([r["text"] for r in h["items"]],["开头","你好"])
        self.f.rename(self.base/"old")
        self.f.write_bytes(self.line("new"))
        with self.assertRaises(ValueError):
            bridge.history(self.sid,0,h["token"])

    def test_pages(self):
        self.f.write_bytes(b"".join(self.line("编号"+str(i)) for i in range(500)))
        bridge.scan()
        end = None
        msgs = []
        with patch.object(bridge,"PAGE",1200):
            for _ in range(100):
                res=bridge.history(self.sid,end,None)
                msgs = [r["text"] for r in res["items"]]+msgs
                end=res["cursor"]
                if not end: break
        self.assertEqual(msgs,["编号"+str(i) for i in range(500)])

    def test_links_and_stale_inputs(self):
        other=self.base/"other"
        other.write_bytes(self.line("no"))
        self.f.symlink_to(other)
        self.assertFalse(bridge.scan()["sessions"])
        with self.assertRaises(KeyError):
            bridge.history("../other",None,None)
        with self.assertRaises(ValueError):
            bridge.request(dict(op="input",key="stale",text="y"))
        with self.assertRaises(ValueError):
            bridge.attach(dict(op="attach",sid=self.sid))

if __name__=="__main__":
    unittest.main()
