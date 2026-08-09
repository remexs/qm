import json, time, urllib.request, urllib.error, sys

BASE = "http://127.0.0.1:8096"
PROJECT_ID = "03bc6eca-83b6-4f0d-8e0d-647495b449bf"
SCOPE = f"group:web-project-{PROJECT_ID}"
MODEL = "deepseek-v4-flash"

def ck(user):
    req = urllib.request.Request(f"{BASE}/signin", method="POST",
        headers={"content-type": "application/json"}, data=json.dumps({"user": user}).encode())
    r = urllib.request.urlopen(req, timeout=10)
    return r.headers.get("set-cookie", "").split("webuiuser=")[1].split(";")[0]

def api(user, method, path, body=None, timeout=30):
    token = ck(user)
    headers = {"Cookie": f"webuiuser={token}"}
    data = None
    if body is not None:
        headers["content-type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(f"{BASE}{path}", method=method, headers=headers, data=data)
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
        return json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return {"error": e.code, "message": e.read().decode()[:200]}

def session_entries(user, thread_ref):
    d = api(user, "GET", "/api/sessions")
    for s in (d.get("sessions") or []):
        if s.get("threadRef") == thread_ref:
            det = api(user, "GET", f"/api/sessions/{s['id']}")
            return det.get("entries") or []
    return None

def request_agent_review(user, task, material):
    step_label = task.get("steps", [{}])
    text = f"请审核任务「{task['title']}」当前环节的以下材料，给出审核意见（结论/待办/风险），请用中文回复：\n{material}"
    r = api(user, "POST", "/api/turn", {"text": text, "model": MODEL, "scopeId": SCOPE, "threadRef": task["threadRef"]}, timeout=20)
    if isinstance(r, dict) and "error" in r:
        return f"turn_error:{r.get('error')}"
    before = 0
    for _ in range(48):
        time.sleep(5)
        entries = session_entries(user, task["threadRef"])
        if entries is None:
            continue
        if len(entries) > before:
            for e in reversed(entries[before:]):
                t = (e.get("payload") or {}).get("text") or ""
                if not t:
                    continue
                is_web = e.get("type") == "tool_call" and (e.get("payload") or {}).get("tool") == "web"
                is_zh = e.get("type") == "assistant" and any("\u4e00" <= c <= "\u9fff" for c in t)
                if is_web or is_zh:
                    return t[:400]
            before = len(entries)
    return "(agent 审核超时，继续推进)"

def run_linear():
    print("=== 串行流程（工地审批）===")
    task = api("zhili-chief", "POST", "/api/tasks", {"projectId": PROJECT_ID, "title": "工地A施工备案审批（串行）", "workflowId": "site-approval"})
    if isinstance(task, dict) and "error" in task:
        print("创建失败:", task); return None
    task = task.get("task", task)
    tid, thread = task["id"], task["threadRef"]
    print(f"任务创建: {tid} thread={thread}")
    steps = [
        ("filing", "kance-manager", "工地A备案材料已提交：施工许可证、图纸、安全方案齐全。"),
        ("survey", "kance-surveyor", "现场勘察完成：场地平整、无地下管线冲突，符合开工条件。"),
        ("chief_review", "kance-chief", "勘察部长审批：勘察结论可靠，同意开工，建议注意雨季排水。"),
        ("handoff", "kance-chief", "转治理部：勘察与部长审批已完成，请治理部进行资质与合规审核。"),
        ("qualification", "zhili-agent", "资质审核：施工方资质齐全（壹级），人员持证上岗，符合要求。"),
        ("final_review", "zhili-chief", "最终审批：全部环节通过，同意工地A开工。"),
    ]
    for step, user, conclusion in steps:
        cur = api(user, "GET", f"/api/tasks/{tid}")
        t = cur.get("task", cur)
        print(f"  环节 [{step}] assignee={user} 当前={t.get('currentStep')} 状态={t.get('status')}")
        opinion = request_agent_review(user, t, conclusion)
        print(f"    agent 意见: {opinion[:80]}...")
        r = api(user, "POST", f"/api/tasks/{tid}/advance", {"step": step, "conclusion": conclusion})
        if isinstance(r, dict) and "error" in r:
            print(f"    advance 失败: {r}"); break
        t2 = r.get("task", r)
        print(f"    推进后: 当前={t2.get('currentStep')} 状态={t2.get('status')}")
        if t2.get("status") == "approved":
            print(f"  ✅ 任务已通过 (approved)")
            break
        if t2.get("status") == "branching":
            print(f"  ⚠️ 进入分支模式（并行流程？）")
    return task

def run_parallel():
    print("\n=== 并行流程（工地审批·多部门）===")
    task = api("zhili-chief", "POST", "/api/tasks", {"projectId": PROJECT_ID, "title": "工地B施工备案审批（并行·多部门）", "workflowId": "site-approval-parallel"})
    if isinstance(task, dict) and "error" in task:
        print("创建失败:", task); return None
    task = task.get("task", task)
    tid, thread = task["id"], task["threadRef"]
    print(f"任务创建: {tid} thread={thread}")
    steps = [("filing", "kance-manager", "工地B备案材料已提交：施工许可、环评、渣土运输方案。")]
    for step, user, conclusion in steps:
        t = api(user, "GET", f"/api/tasks/{tid}").get("task", {})
        opinion = request_agent_review(user, t, conclusion)
        print(f"  环节 [{step}] agent 意见: {opinion[:60]}...")
        r = api(user, "POST", f"/api/tasks/{tid}/advance", {"step": step, "conclusion": conclusion})
        t2 = r.get("task", r)
        print(f"  推进后: 当前={t2.get('currentStep')} 状态={t2.get('status')}")
    time.sleep(6)
    lst = api("zhili-chief", "GET", f"/api/tasks?projectId={PROJECT_ID}")
    subs = [x for x in (lst.get("tasks") or []) if x.get("parentId") == tid]
    print(f"  分支子任务: {len(subs)} 个")
    for st in subs:
        print(f"    子任务 {st['id']} 分支={st.get('branch')} 环节={st.get('currentStep')} assignee={st.get('currentAssignee')}")
        user = st.get("currentAssignee")
        if not user:
            print("    子任务无 assignee，跳过"); continue
        conclusion = f"{st.get('branch')} 环节完成：相关材料已核查，符合要求。"
        opinion = request_agent_review(user, st, conclusion)
        print(f"      agent 意见: {opinion[:60]}...")
        r = api(user, "POST", f"/api/tasks/{st['id']}/advance", {"step": st.get("currentStep"), "conclusion": conclusion})
        st2 = r.get("task", r)
        print(f"      推进后: 环节={st2.get('currentStep')} 状态={st2.get('status')}")
        if st2.get("status") == "approved" or st2.get("currentStep") != st.get("currentStep"):
            nxt = st2.get("currentStep")
            if nxt and nxt != st.get("currentStep"):
                user2 = st2.get("currentAssignee")
                if user2:
                    conclusion2 = f"{st2.get('branch')} 后续环节完成：复核无误，通过。"
                    opinion2 = request_agent_review(user2, st2, conclusion2)
                    print(f"      agent 意见: {opinion2[:60]}...")
                    r2 = api(user2, "POST", f"/api/tasks/{st['id']}/advance", {"step": nxt, "conclusion": conclusion2})
                    st3 = r2.get("task", r2)
                    print(f"      再推进: 环节={st3.get('currentStep')} 状态={st3.get('status')}")
    time.sleep(10)
    parent = api("zhili-chief", "GET", f"/api/tasks/{tid}").get("task", {})
    print(f"  父任务: 环节={parent.get('currentStep')} 状态={parent.get('status')}")
    if parent.get("status") == "in_review" and parent.get("currentStep") == "final_review":
        opinion = request_agent_review("zhili-chief", parent, "最终审批：并行核查全部完成，同意工地B开工。")
        print(f"  final_review agent 意见: {opinion[:60]}...")
        r = api("zhili-chief", "POST", f"/api/tasks/{tid}/advance", {"step": "final_review", "conclusion": "最终审批：并行核查全部完成，同意工地B开工。"})
        t2 = r.get("task", r)
        print(f"  ✅ 最终推进: 状态={t2.get('status')}")
    return task

if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "linear"
    if which == "linear":
        run_linear()
    else:
        run_parallel()
