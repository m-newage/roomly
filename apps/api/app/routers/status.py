"""Public status page (`/`) and machine-readable status (`/api/status`).

Neither endpoint needs auth and neither exposes secrets: only versions, uptime and
reachability of the database.
"""
import os
import platform
import time
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse
from sqlalchemy import text

from app.db.session import engine

router = APIRouter()
_started = time.monotonic()
_started_at = datetime.now(timezone.utc)


@router.get("/api/status", tags=["health"], summary="Detailed service status")
async def status(request: Request):
    """Always answers 200 while the process is alive; `status` is `degraded` if the database is unreachable."""
    db: dict = {"ok": False, "latency_ms": None, "error": None}
    t0 = time.perf_counter()
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        db.update(ok=True, latency_ms=round((time.perf_counter() - t0) * 1000, 1))
    except Exception as exc:  # report, never raise: the page must be able to show the failure
        db["error"] = type(exc).__name__
    app = request.app
    routes = [
        {"path": r.path, "methods": sorted(m for m in r.methods if m not in ("HEAD", "OPTIONS")),
         "tag": (r.tags[0] if getattr(r, "tags", None) else "other")}
        for r in app.routes if getattr(r, "methods", None) and r.path.startswith("/api")
    ]
    return {
        "status": "ok" if db["ok"] else "degraded",
        "service": app.title,
        "version": app.version,
        "started_at": _started_at.isoformat(),
        "uptime_seconds": round(time.monotonic() - _started),
        "server_time": datetime.now(timezone.utc).isoformat(),
        "pid": os.getpid(),
        "python": platform.python_version(),
        "database": db,
        "endpoints": sorted(routes, key=lambda r: (r["tag"], r["path"])),
    }


@router.get("/", response_class=HTMLResponse, include_in_schema=False)
async def status_page():
    return HTMLResponse(PAGE)


PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Roomly API Status</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--fg:#1a1d21;--mute:#667085;--line:#e4e7ec;--ok:#12805c;--bad:#c0262d;--warn:#b25e09}
@media(prefers-color-scheme:dark){:root{--bg:#111418;--card:#1b1f25;--fg:#e8eaed;--mute:#98a2b3;--line:#2c323a;--ok:#3ecf8e;--bad:#ff6b6b;--warn:#f5a524}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:880px;margin:0 auto;padding:32px 16px}
h1{font-size:22px;margin:0 0 4px}.sub{color:var(--mute);margin:0 0 24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 20px;margin-bottom:16px}
.hero{display:flex;align-items:center;gap:14px}
.dot{width:16px;height:16px;border-radius:50%;background:var(--mute);flex:none}
.up .dot{background:var(--ok);box-shadow:0 0 0 4px color-mix(in srgb,var(--ok) 25%,transparent)}
.down .dot{background:var(--bad)}.degraded .dot{background:var(--warn)}
.hero b{font-size:18px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.k{color:var(--mute);font-size:12px;text-transform:uppercase;letter-spacing:.04em}.v{font-size:17px;font-weight:600}
a{color:inherit}.links a{display:inline-block;margin:0 8px 8px 0;padding:6px 12px;border:1px solid var(--line);border-radius:8px;text-decoration:none}
.links a:hover,.links a:focus-visible{border-color:var(--fg)}
h2{font-size:15px;margin:0 0 10px}table{width:100%;border-collapse:collapse;font-size:13px}
td,th{text-align:left;padding:5px 6px;border-top:1px solid var(--line)}th{color:var(--mute);font-weight:500;border-top:0}
code{font-family:ui-monospace,monospace}.m{display:inline-block;min-width:52px;color:var(--mute)}
details{margin-top:6px}summary{cursor:pointer;font-weight:600}
</style></head><body><main>
<h1>Roomly API</h1><p class="sub" id="where"></p>
<div class="card hero" id="hero" role="status" aria-live="polite"><span class="dot"></span><div><b id="state">Checking…</b><div class="sub" id="detail" style="margin:0"></div></div></div>
<div class="card grid">
 <div><div class="k">Database</div><div class="v" id="db">–</div></div>
 <div><div class="k">DB latency</div><div class="v" id="lat">–</div></div>
 <div><div class="k">Uptime</div><div class="v" id="up">–</div></div>
 <div><div class="k">Version</div><div class="v" id="ver">–</div></div>
 <div><div class="k">Python / PID</div><div class="v" id="py">–</div></div>
 <div><div class="k">Last checked</div><div class="v" id="last">–</div></div>
</div>
<div class="card links"><h2>Documentation</h2>
 <a href="/docs">Swagger UI</a><a href="/redoc">ReDoc</a><a href="/openapi.json">openapi.json</a>
 <a href="/api/health">/api/health</a><a href="/api/status">/api/status</a></div>
<div class="card"><h2>Endpoints <span class="sub" id="count"></span></h2><div id="eps"></div></div>
</main>
<script>
const $=id=>document.getElementById(id);
$("where").textContent=location.host+" · refreshes every 5 s";
const dur=s=>{const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return(d?d+"d ":"")+(h?h+"h ":"")+m+"m "+(s%60)+"s"};
function set(cls,title,detail){$("hero").className="card hero "+cls;$("state").textContent=title;$("detail").textContent=detail}
async function tick(){
 try{
  const r=await fetch("/api/status",{cache:"no-store"});if(!r.ok)throw new Error("HTTP "+r.status);
  const s=await r.json();
  set(s.status==="ok"?"up":"degraded",s.status==="ok"?"API is running":"API is up, database unreachable",s.service);
  $("db").textContent=s.database.ok?"Connected":"Unreachable ("+s.database.error+")";
  $("lat").textContent=s.database.latency_ms==null?"–":s.database.latency_ms+" ms";
  $("up").textContent=dur(s.uptime_seconds);$("ver").textContent=s.version;
  $("py").textContent=s.python+" / "+s.pid;
  const by={};s.endpoints.forEach(e=>(by[e.tag]??=[]).push(e));
  $("count").textContent="("+s.endpoints.length+")";
  const open=[...document.querySelectorAll("#eps details[open]")].map(d=>d.dataset.t);
  $("eps").replaceChildren(...Object.entries(by).map(([t,list])=>{
   const d=document.createElement("details");d.dataset.t=t;d.open=open.includes(t);
   const sm=document.createElement("summary");sm.textContent=t+" ("+list.length+")";d.append(sm);
   const tb=document.createElement("table");
   list.forEach(e=>{const tr=tb.insertRow();tr.insertCell().innerHTML='<span class="m"></span>';
    tr.cells[0].firstChild.textContent=e.methods.join(",");const c=tr.insertCell(),code=document.createElement("code");code.textContent=e.path;c.append(code)});
   d.append(tb);return d}));
 }catch(e){set("down","API is not responding",String(e.message||e));["db","lat","up"].forEach(i=>$(i).textContent="–")}
 $("last").textContent=new Date().toLocaleTimeString();
}
tick();setInterval(tick,5000);
</script></body></html>
"""
