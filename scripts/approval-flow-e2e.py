import json, urllib.request, urllib.error

PID = "e794c138-7e07-4ddf-9cde-03a06b9e9218"
BASE = "http://127.0.0.1:8096"
passed, failed = 0, 0

def cookie(user):
    with open(f'/tmp/cookie-{user}.txt') as f:
        for line in f:
            if line.startswith('#HttpOnly_'):
                return f"webuiuser={line.strip().split(chr(9))[6]}"

def api(user, path, body=None):
    h = {'Cookie': cookie(user)}
    if body is not None:
        h['content-type'] = 'application/json'
        req = urllib.request.Request(BASE+path, method="POST", headers=h, data=json.dumps(body, ensure_ascii=False).encode())
    else:
        req = urllib.request.Request(BASE+path, headers=h)
    try:
        return json.load(urllib.request.urlopen(req, timeout=20))
    except urllib.error.HTTPError as e:
        return {"error": e.code, "msg": e.read().decode()[:150]}

def check(name, cond, detail=""):
    global passed, failed
    if cond: passed += 1; print(f"  ✔ {name}")
    else: failed += 1; print(f"  ✘ {name} {detail}")

print("=" * 50)
print("审批流程自动测试")
print("=" * 50)

# 1. 新建任务
print("\n[1] 创建任务（工地管理员）")
r = api("kance-manager", "/api/tasks", {"projectId": PID, "title": "自动测试工地审批"})
tid = r.get("task", {}).get("id")
check("任务创建", bool(tid), str(r))
t = r.get("task", {})
check("初始环节=filing", t.get("currentStep") == "filing", str(t.get("currentStep")))
check("初始负责人=kance-manager", t.get("currentAssignee") == "kance-manager")

# 2. 非负责人操作应被允许？——项目成员都可操作（设计如此），验证环节匹配
print("\n[2] 错误环节推进（应拒绝）")
r = api("kance-surveyor", f"/api/tasks/{tid}/advance", {"step": "survey", "conclusion": "跳步"})
check("跳步被拒", r.get("error") == 400, json.dumps(r))

# 3. 正常推进 filing → survey
print("\n[3] filing → survey")
r = api("kance-manager", f"/api/tasks/{tid}/advance", {"step": "filing", "conclusion": "备案资料核对：7项具备9项缺失", "packet": {"todos": ["补渣土量证明"], "risks": ["无消纳协议"]}})
t = r.get("task", {})
check("filing 推进成功", r.get("error") is None, json.dumps(r))
check("环节→survey", t.get("currentStep") == "survey")
check("负责人→kance-surveyor", t.get("currentAssignee") == "kance-surveyor")
check("filing 结论已记录", t.get("stepConclusions", {}).get("filing") is not None)
check("filing 交接包已记录", t.get("handoffPackets", {}).get("filing", {}).get("todos") == ["补渣土量证明"])

# 4. survey → chief_review
print("\n[4] survey → chief_review（勘察科员）")
r = api("kance-surveyor", f"/api/tasks/{tid}/advance", {"step": "survey", "conclusion": "勘察要点核验：地质/围挡防尘待补"})
t = r.get("task", {})
check("survey 推进成功", r.get("error") is None)
check("环节→chief_review", t.get("currentStep") == "chief_review")
check("负责人→kance-chief", t.get("currentAssignee") == "kance-chief")

# 5. chief_review → handoff
print("\n[5] chief_review → handoff（勘察部长）")
r = api("kance-chief", f"/api/tasks/{tid}/advance", {"step": "chief_review", "conclusion": "备案与勘察不齐，不予批准转治理部"})
t = r.get("task", {})
check("chief_review 推进成功", r.get("error") is None)
check("环节→handoff", t.get("currentStep") == "handoff")

# 6. handoff → qualification
print("\n[6] handoff → qualification（转治理部）")
r = api("kance-chief", f"/api/tasks/{tid}/advance", {"step": "handoff", "conclusion": "勘察部审批通过流转治理部"})
t = r.get("task", {})
check("handoff 推进成功", r.get("error") is None)
check("环节→qualification", t.get("currentStep") == "qualification")
check("负责人→zhili-agent", t.get("currentAssignee") == "zhili-agent")

# 7. qualification → final_review
print("\n[7] qualification → final_review（治理坐席员）")
r = api("zhili-agent", f"/api/tasks/{tid}/advance", {"step": "qualification", "conclusion": "四项资质材料未提交，审核暂缓"})
t = r.get("task", {})
check("qualification 推进成功", r.get("error") is None)
check("环节→final_review", t.get("currentStep") == "final_review")
check("负责人→zhili-chief", t.get("currentAssignee") == "zhili-chief")

# 8. final_review → approved
print("\n[8] final_review → approved（治理部长）")
r = api("zhili-chief", f"/api/tasks/{tid}/advance", {"step": "final_review", "conclusion": "汇总各环节，材料不全，退回补正"})
t = r.get("task", {})
check("final_review 推进成功", r.get("error") is None)
check("任务 approved", t.get("status") == "approved", str(t.get("status")))
check("历史 7 条", len(t.get("history", [])) == 7, str(len(t.get("history", []))))

# 9. 任务详情完整性
print("\n[9] 任务详情完整性")
d = api("kance-surveyor", f"/api/tasks/{tid}")
t = d.get("task", {})
conclusions = [k for k in t.get("stepConclusions", {}) if t["stepConclusions"][k]]
check("6 环节结论齐全", len(conclusions) == 6, str(conclusions))
check("交接包 6 个", len(t.get("handoffPackets", {})) == 6)
check("项目成员可读", d.get("error") is None)

# 10. 退回路径（新任务验证 return）
print("\n[10] 退回路径（return 到 filing）")
r2 = api("kance-manager", "/api/tasks", {"projectId": PID, "title": "退回测试任务"})
tid2 = r2.get("task", {}).get("id")
api("kance-manager", f"/api/tasks/{tid2}/advance", {"step": "filing", "conclusion": "初审"})
api("kance-surveyor", f"/api/tasks/{tid2}/advance", {"step": "survey", "conclusion": "勘察"})
r = api("kance-chief", f"/api/tasks/{tid2}/return", {"toStep": "filing", "reason": "备案材料不全"})
t = r.get("task", {})
check("退回成功", r.get("error") is None)
check("状态=returned", t.get("status") == "returned")
check("退回至 filing", t.get("currentStep") == "filing")
check("负责人回到 kance-manager", t.get("currentAssignee") == "kance-manager")

# 11. 归档
print("\n[11] 归档")
r = api("zhili-chief", f"/api/tasks/{tid}/archive", {"archived": True})
check("归档成功", r.get("task", {}).get("archived") is True)
l = api("zhili-chief", f"/api/tasks?projectId={PID}&archived=true")
check("归档列表含任务", any(x["id"] == tid for x in l.get("tasks", [])))

print("\n" + "=" * 50)
print(f"结果: {passed} 通过 / {failed} 失败")
print("=" * 50)
