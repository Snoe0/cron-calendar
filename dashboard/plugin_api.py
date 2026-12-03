"""Cron Calendar backend, mounted at /api/plugins/cron-calendar/.

GET /occurrences?start=<iso>&end=<iso>
    Every cron job in every profile, with its run times expanded over [start, end).
Read-only. Pause/resume/remove go through the gateway's own cron.manage RPC.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

_log = logging.getLogger(__name__)
router = APIRouter()

MAX_PER_JOB = 3000  # safety cap (an every-minute job over 6 weeks is ~60k)


def _roots() -> list[tuple[str, Path]]:
    from hermes_constants import get_default_hermes_root

    root = Path(get_default_hermes_root())
    out = [("default", root)]
    pdir = root / "profiles"
    if pdir.is_dir():
        out += [(p.name, p) for p in sorted(pdir.iterdir()) if p.is_dir()]
    return out


def _raw_schedule(s: dict) -> str:
    """The editable form of a schedule, accepted back by the cron scheduler's parser."""
    k = s.get("kind")
    if k == "cron":
        return s.get("expr", "")
    if k == "interval":
        return f"every {s.get('minutes')}m"
    if k == "once":
        return s.get("run_at", "")
    return s.get("display", "")


def _parse(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _tz(job):
    name = job.get("timezone")
    if name:
        try:
            return ZoneInfo(name)
        except Exception:
            pass
    return timezone.utc


def expand(job: dict, start: datetime, end: datetime) -> list[str]:
    sched = job.get("schedule") or {}
    kind = sched.get("kind")
    out: list[datetime] = []
    if kind == "cron":
        from croniter import croniter

        tz = _tz(job)
        it = croniter(sched.get("expr", ""), start.astimezone(tz) - timedelta(seconds=1))
        while len(out) < MAX_PER_JOB:
            nxt = it.get_next(datetime)
            if nxt >= end:
                break
            out.append(nxt)
    elif kind == "interval":
        minutes = int(sched.get("minutes") or 0)
        anchor = _parse(job.get("next_run_at")) or _parse(job.get("last_run_at"))
        if minutes > 0 and anchor:
            step = timedelta(minutes=minutes)
            if anchor < start:  # jump to the first slot >= start
                anchor += step * (int((start - anchor) / step))
                while anchor < start:
                    anchor += step
            while anchor < end and len(out) < MAX_PER_JOB:
                out.append(anchor)
                anchor += step
    elif kind == "once":
        at = _parse(sched.get("run_at"))
        if at and start <= at < end:
            out.append(at)
    return [d.astimezone(timezone.utc).isoformat() for d in out]


@router.get("/occurrences")
def occurrences(start: str, end: str):
    s, e = _parse(start), _parse(end)
    if not s or not e or e <= s or (e - s) > timedelta(days=100):
        raise HTTPException(400, "start/end must be ISO timestamps, end > start, span <= 100 days")
    jobs = []
    for profile, home in _roots():
        f = home / "cron" / "jobs.json"
        if not f.is_file():
            continue
        try:
            data = json.loads(f.read_text())
        except Exception:
            _log.warning("cron-calendar: cannot read %s", f, exc_info=True)
            continue
        for j in data.get("jobs", []):
            runnable = j.get("enabled", True) and j.get("state") != "completed"
            try:
                # Paused/completed jobs still appear (greyed) so they can be resumed from the UI.
                times = expand(j, s, e) if (runnable or (j.get("schedule") or {}).get("kind") != "once") else []
            except Exception:
                _log.warning("cron-calendar: cannot expand %s", j.get("id"), exc_info=True)
                times = []
            sched = j.get("schedule") or {}
            jobs.append({
                "id": j.get("id"), "profile": profile, "name": j.get("name") or j.get("id"),
                "schedule": sched.get("display") or sched.get("expr") or sched.get("kind"),
                "kind": sched.get("kind"), "schedule_raw": _raw_schedule(sched), "timezone": j.get("timezone"),
                "enabled": bool(j.get("enabled", True)), "state": j.get("state"),
                "deliver": j.get("deliver"), "skills": j.get("skills") or [],
                "prompt": (j.get("prompt") or ""),
                "next_run_at": j.get("next_run_at"), "last_run_at": j.get("last_run_at"),
                "last_status": j.get("last_status"), "last_error": j.get("last_error"),
                "occurrences": times, "truncated": len(times) >= MAX_PER_JOB,
            })
    return {"generated_at": datetime.now(timezone.utc).isoformat(), "jobs": jobs}


class JobPatch(BaseModel):
    name: Optional[str] = None
    schedule: Optional[str] = None
    prompt: Optional[str] = None
    deliver: Optional[str] = None
    timezone: Optional[str] = None


@router.patch("/jobs/{profile}/{job_id}")
def update_job(profile: str, job_id: str, body: JobPatch):
    """Edit a job through the same code path as the agent's own cronjob(action='update')."""
    homes = dict(_roots())
    if profile not in homes:
        raise HTTPException(404, f"unknown profile {profile!r}")
    fields = {k: v.strip() for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    if "prompt" in fields:
        fields["prompt"] = body.prompt  # keep the user's whitespace/newlines
    if not fields:
        raise HTTPException(400, "nothing to change")
    if "name" in fields and not fields["name"]:
        raise HTTPException(400, "name can't be empty")
    from cron.plugin_api import _home_scope
    from tools.cronjob_tools import cronjob

    with _home_scope(homes[profile]):
        res = json.loads(cronjob(action="update", job_id=job_id, **fields))
    if not res.get("success", True) or res.get("error"):
        raise HTTPException(400, res.get("error") or "update failed")
    return res
