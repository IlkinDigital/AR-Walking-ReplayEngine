"""Analysis-safe playback for Quest LabChase position logs.

Only recorded head positions are treated as measured. Track corners must be
supplied in the same Points[0]-relative local coordinate frame; old logs do
NOT contain capsule positions or individual blink events.
"""
from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass
from typing import Optional

import numpy as np
import pandas as pd
import plotly.graph_objects as go
from plotly.subplots import make_subplots

REQUIRED = ("Time", "Position.x", "Position.y", "Position.z")
MAX_FRAMES = 130
OVERLAY_RE = re.compile(
    r"^(?:(BSOD|White))?(30|45|60|70|80|90)(Vertical|Horizontal|Square)"
    r"(Monocular|Binocular)(Start|Stop)$", re.I
)


@dataclass(frozen=True)
class Lap:
    label: str
    start_idx: int
    stop_idx: int
    complete: bool


def clock_to_seconds(series: pd.Series) -> pd.Series:
    """Quest time is HH-mm-ss.fff without date; unwrap midnight rollover."""
    t = pd.to_timedelta(series.astype(str).str.replace("-", ":", regex=False), errors="coerce")
    values = t.dt.total_seconds().to_numpy(float)
    rollover = 0.0
    prev = None
    for j in range(len(values)):
        if not np.isfinite(values[j]):
            continue
        current = values[j] + rollover
        if prev is not None and current < prev - 43200:
            rollover += 86400.0
            current += 86400.0
        values[j] = current
        prev = current
    return pd.Series(values, index=series.index)


def parse_csv(file_bytes: bytes) -> tuple[pd.DataFrame, list[str]]:
    """Parse Unity trailing commas, repeated spreadsheet headers and time."""
    reader = csv.reader(io.StringIO(file_bytes.decode("utf-8-sig")))
    rows = [list(r) for r in reader if any(x.strip() for x in r)]
    if not rows:
        raise ValueError("CSV is empty.")
    header = [h.strip() for h in rows[0]]
    while header and not header[-1]:
        header.pop()
    missing = [c for c in REQUIRED if c not in header]
    if missing:
        raise ValueError(f"Quest CSV missing {missing}. Available: {header}")
    data = []
    repeated = extra = 0
    for row in rows[1:]:
        if row[0].strip().lower() == "time" and "Position.x" in [v.strip() for v in row]:
            repeated += 1
            continue
        while len(row) > len(header) and not row[-1].strip():
            row.pop()
        if len(row) > len(header):
            extra += 1
        row = row[:len(header)] + [""] * max(0, len(header) - len(row))
        data.append([x.strip() for x in row])
    df = pd.DataFrame(data, columns=header)
    for col in REQUIRED[1:]:
        df[col] = pd.to_numeric(df[col], errors="coerce")
    warnings = []
    if repeated:
        warnings.append(f"Ignored {repeated} repeated CSV header row(s).")
    if extra:
        warnings.append(f"Trimmed nonempty extra CSV fields in {extra} rows; review export formatting.")
    absolute = clock_to_seconds(df["Time"])
    invalid = absolute.isna() | df[list(REQUIRED[1:])].isna().any(axis=1)
    if invalid.any():
        warnings.append(f"Dropped {int(invalid.sum())} rows missing valid time or headset positions.")
        df = df.loc[~invalid].copy()
        absolute = absolute.loc[~invalid]
    if df.empty:
        raise ValueError("No valid position samples.")
    df = df.reset_index(drop=True)
    df["clock_s"] = absolute.to_numpy(float)
    df["elapsed_s"] = df["clock_s"] - df["clock_s"].iloc[0]
    if (df["elapsed_s"].diff().dropna() < 0).any():
        warnings.append("Non-monotonic timestamps. Check for merged sessions or clock changes.")
    df, unknown_markers = decode_overlay_stream(df)
    if unknown_markers:
        warnings.append(f"Could not decode {unknown_markers} nonempty overlay markers; their state isn't inferred.")
    return df, warnings


def decode_overlay_stream(df: pd.DataFrame) -> tuple[pd.DataFrame, int]:
    """Forward-fill the most recently logged *overlay manager* state.

    A Start/Stop in Flashing does NOT mean a physical blink. These are
    changes of the screen manager's descriptive state.
    """
    states = []
    config = None
    current_on = None
    event_names = []
    unknown = 0
    for raw in (df["Flashing"] if "Flashing" in df else pd.Series([""] * len(df))):
        val = str(raw).strip()
        event_names.append("")
        if val:
            match = OVERLAY_RE.fullmatch(val.replace(" ", ""))
            if match:
                kind, fov, orientation, eyes, verb = match.groups()
                config = (int(fov), orientation.capitalize(), eyes.capitalize(), (kind or "unspecified").upper())
                current_on = verb.lower() == "start"
                event_names[-1] = "Overlay ON" if current_on else "Overlay OFF"
            else:
                unknown += 1
        states.append((config, current_on))
    df = df.copy()
    df["overlay_config"] = [
        f"{c[0]}° {c[1]} · {c[2]} · {c[3]}" if c else None
        for c, _ in states
    ]
    df["overlay_fov"] = [c[0] if c else np.nan for c, _ in states]
    df["overlay_orientation"] = [c[1] if c else None for c, _ in states]
    df["overlay_on"] = pd.Series([b for _, b in states], dtype="boolean")
    df["overlay_event"] = event_names
    return df, unknown


def split_laps(df: pd.DataFrame) -> tuple[list[Lap], list[str]]:
    if "Start/Stop" not in df:
        return [Lap("Entire recording (no lap events)", 0, len(df) - 1, False)], [
            "No capsule Start/Stop field. Recording presented as one segment."
        ]
    s = df["Start/Stop"].fillna("").astype(str).str.strip().str.lower()
    active = None
    laps = []
    warnings = []
    for idx, v in enumerate(s):
        if v == "start":
            if active is not None:
                laps.append(Lap(f"Lap {len(laps)+1} (missing Stop)", active, idx-1, False))
                warnings.append(f"Repeated Start at Quest row {idx+1}.")
            active = idx
        elif v == "stop":
            if active is None:
                warnings.append(f"Unmatched Stop at Quest row {idx+1}.")
            else:
                laps.append(Lap(f"Lap {len(laps)+1}", active, idx, True))
                active = None
    if active is not None:
        laps.append(Lap(f"Lap {len(laps)+1} (missing Stop)", active, len(df)-1, False))
    if not laps:
        laps = [Lap("Entire recording (no complete lap markers)", 0, len(df)-1, False)]
        warnings.append("No Start/Stop pair. Showing all valid samples.")
    return laps, warnings


def lap_data(df: pd.DataFrame, lap: Lap) -> pd.DataFrame:
    d = df.iloc[lap.start_idx:lap.stop_idx+1].copy().reset_index(drop=True)
    d["lap_time_s"] = d["elapsed_s"] - d["elapsed_s"].iloc[0]
    return d


def overlay_intervals(d: pd.DataFrame) -> list[tuple[float, float]]:
    """Active intervals derived from decoded state with the previous events carried forward."""
    tt = d["lap_time_s"].to_numpy(float)
    on = d["overlay_on"].fillna(False).astype(bool).to_numpy()
    intervals = []
    start = None
    for i, state in enumerate(on):
        if state and start is None:
            start = float(tt[i])
        if start is not None and not state:
            if tt[i] > start:
                intervals.append((start, float(tt[i])))
            start = None
    if start is not None and tt[-1] > start:
        intervals.append((start, float(tt[-1])))
    return intervals


def overlay_summary(d: pd.DataFrame) -> dict:
    active = d.loc[d["overlay_on"].fillna(False)]
    known = d["overlay_config"].dropna()
    cfgs = (active["overlay_config"].dropna() if not active.empty else known).value_counts()
    config = str(cfgs.index[0]) if len(cfgs) else "Unknown: no decodable state"
    distinct = known.drop_duplicates().tolist()
    intervals = overlay_intervals(d)
    duration = float(sum(e - s for s, e in intervals))
    return dict(configuration=config, multiple=len(distinct)>1,
                config_history=distinct, active_s=duration, intervals=intervals,
                events=int((d["overlay_event"].str.len() > 0).sum()))


def parse_corners(text: str) -> np.ndarray | None:
    """Four lines 'x,z' in exact Path.Points waypoint order, local to Points[0]."""
    if not text.strip():
        return None
    try:
        lines = [l.strip() for l in text.splitlines() if l.strip()]
        rows = []
        for line in lines:
            comps = [x.strip() for x in line.replace(";", ",").split(",")]
            if len(comps) != 2:
                raise ValueError("Each waypoint must contain exactly x,z")
            rows.append([float(comps[0]), float(comps[1])])
        c = np.array(rows, float)
        if c.shape != (4, 2) or not np.all(np.isfinite(c)):
            raise ValueError("Four finite x,z pairs required")
        if np.hypot(*(c[0] - [0, 0])) > 0.5:
            raise ValueError("P0 should be (0,0) in Points[0]-local coordinates; check frame")
        for k in range(4):
            if np.linalg.norm(c[k] - c[(k+1) % 4]) < 1e-6:
                raise ValueError("Zero-length track edge")
        cross = [np.cross(c[(i+1)%4]-c[i], c[(i+2)%4]-c[(i+1)%4]) for i in range(4)]
        if max(cross) * min(cross) <= 0:
            raise ValueError("Waypoints must follow a simple, non-self-intersecting rectangle in perimeter order")
        return c
    except ValueError as exc:
        raise ValueError(f"Invalid track corners: {exc}") from exc


def closest_reference(x: np.ndarray, z: np.ndarray, corners: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unsigned horizontal-plane distance to the nearest *line segment* of reference."""
    pos = np.column_stack([np.asarray(x,float), np.asarray(z,float)])
    best_dist2 = np.full(len(pos), np.inf)
    best_p = np.full_like(pos, np.nan)
    for idx in range(4):
        a, b = corners[idx], corners[(idx+1) % 4]
        v = b-a
        u = np.clip(((pos-a)@v)/(v@v), 0.0, 1.0)
        proj = a + u[:,None]*v
        sq = np.sum((pos-proj)**2,axis=1)
        keep = sq < best_dist2
        best_dist2[keep] = sq[keep]
        best_p[keep] = proj[keep]
    return np.sqrt(best_dist2), best_p


def constant_speed_capsule(d: pd.DataFrame, corners: np.ndarray, offset_local: float) -> np.ndarray:
    """A DRAWING ONLY; exact capsule positions can't be recovered from existing CSV.

    Illustrative constant-speed motion along LabChase waypoint order starting
    at the 8-foot offset. This is not the game's randomized speed schedule.
    """
    l01 = np.linalg.norm(corners[1]-corners[0]); l30 = np.linalg.norm(corners[3]-corners[0])
    if abs(l01-l30) < 1e-6 or max(l01,l30) <= offset_local:
        raise ValueError("Reference must have unequal adjacent sides longer than 8-foot offset.")
    outgoing = l01 > l30
    neighbor = corners[1] if outgoing else corners[3]
    start = corners[0] + (neighbor - corners[0]) / np.linalg.norm(neighbor - corners[0]) * offset_local
    travel = [start] + ([corners[1], corners[2], corners[3], corners[0], start]
                       if outgoing else [corners[0], corners[1], corners[2], corners[3], start])
    travel = np.asarray(travel, float)
    seglen = np.linalg.norm(np.diff(travel, axis=0),axis=1)
    ends = np.r_[0.0, np.cumsum(seglen)]
    t = d["lap_time_s"].to_numpy(float)
    if t[-1] <= 0:
        frac = np.zeros(len(t))
    else:
        frac = np.clip(t/t[-1],0,1)
    s = frac * ends[-1]
    out = np.empty((len(t),3),float)
    out[:,0] = np.interp(s, ends, travel[:,0])
    out[:,1] = 0.0 # target height is illustrative too
    out[:,2] = np.interp(s, ends, travel[:,1])
    return out


def target_from_quest(df: pd.DataFrame) -> tuple[np.ndarray | None, str]:
    for prefix in ("Target", "Capsule", "Robot"):
        names = [f"{prefix}.{ax}" for ax in ("x","y","z")]
        if all(n in df.columns for n in names):
            a = df[names].apply(pd.to_numeric,errors="coerce").to_numpy(float)
            return a, f"Recorded {prefix} positions"
    return None, ""


def target_from_file(file_bytes: bytes, quest_df: pd.DataFrame) -> tuple[np.ndarray, str]:
    """Interpolate a separate, same-Quest-clock Target.x/y/z recording."""
    rdr = csv.DictReader(io.StringIO(file_bytes.decode("utf-8-sig")))
    rows = list(rdr)
    if not rows:
        raise ValueError("Target recording has no rows")
    available = rows[0]
    prefix = next((p for p in ("Target","Capsule","Robot") if all(f"{p}.{a}" in available for a in "xyz")),None)
    if prefix is None or "Time" not in available:
        raise ValueError("Target CSV needs Time and Target.x, Target.y, Target.z (or Capsule.* / Robot.*)")
    td = pd.DataFrame(rows)
    time = clock_to_seconds(td["Time"]).to_numpy(float)
    # Apply a single whole-day offset if the Quest session straddles midnight.
    shift = round((float(quest_df["clock_s"].iloc[0]) - float(time[0])) / 86400)*86400
    time += shift
    xyz = td[[f"{prefix}.{a}" for a in "xyz"]].apply(pd.to_numeric,errors="coerce").to_numpy(float)
    valid = np.isfinite(time) & np.isfinite(xyz).all(axis=1)
    time,xyz = time[valid],xyz[valid]
    order = np.argsort(time)
    time, xyz = time[order],xyz[order]
    time, unique = np.unique(time,return_index=True)
    xyz = xyz[unique]
    if len(time)<2 or time[-1]<quest_df.clock_s.iloc[0] or time[0]>quest_df.clock_s.iloc[-1]:
        raise ValueError("Target timestamps do not overlap this Quest CSV; check capture session/timezone.")
    query = quest_df["clock_s"].to_numpy(float)
    out = np.column_stack([np.interp(query,time,xyz[:,j],left=np.nan,right=np.nan) for j in range(3)])
    return out, f"Recorded {prefix} positions (separate file)"


def _frame_idx(n: int, cap: int) -> np.ndarray:
    return np.arange(n) if n<=cap else np.unique(np.rint(np.linspace(0,n-1,cap)).astype(int))


def _build_avatar_template() -> tuple[np.ndarray,np.ndarray,np.ndarray,np.ndarray,list[str]]:
    """An original low-poly standing person mesh, with face-color-coded body parts.

    Coordinates are (track_x, track_z, height) relative to the tracked head.
    This is a visual silhouette, NOT measured body pose or head direction.
    """
    vertices = []
    faces = []
    colors = []

    def add_mesh(v, f, color):
        base=len(vertices)
        vertices.extend(v)
        faces.extend((a+base,b+base,c+base) for a,b,c in f)
        colors.extend([color]*len(f))

    def sphere(center,radius,color,vertical=8,horizontal=10):
        cx,cy,cz=center
        v=[]
        for j in range(vertical+1):
            phi=np.pi*j/vertical
            for k in range(horizontal):
                th=2*np.pi*k/horizontal
                v.append((cx+radius[0]*np.sin(phi)*np.cos(th),
                          cy+radius[1]*np.sin(phi)*np.sin(th),
                          cz+radius[2]*np.cos(phi)))
        f=[]
        for j in range(vertical):
            for k in range(horizontal):
                k2=(k+1)%horizontal
                a=j*horizontal+k; b=j*horizontal+k2
                c=(j+1)*horizontal+k;d=(j+1)*horizontal+k2
                f.extend([(a,b,c),(b,d,c)])
        add_mesh(v,f,color)

    def tube(start,end,radius,color,sides=9):
        p=np.asarray(start,float);q=np.asarray(end,float)
        axis=(q-p)/np.linalg.norm(q-p)
        ref=np.array((0.,1.,0.)) if abs(axis[1])<0.9 else np.array((1.,0.,0.))
        u=np.cross(axis,ref); u/=np.linalg.norm(u)
        w=np.cross(axis,u)
        v=[]
        for base in (p,q):
            for k in range(sides):
                theta=2*np.pi*k/sides
                v.append(tuple(base+radius*(np.cos(theta)*u+np.sin(theta)*w)))
        f=[]
        for k in range(sides):
            a=k; b=(k+1)%sides; c=sides+k; d=sides+(k+1)%sides
            f.extend([(a,b,c),(b,d,c)])
        add_mesh(v,f,color)

    skin="#F3BE96"; jacket="#217A93"; pants="#27384E";shoes="#111B2C"
    # Eye-line / 'head' center is y=0 in template coordinates.
    sphere((0,0,-0.05),(0.15,0.14,0.18),skin)
    tube((0,0,-0.20),(0,0,-0.35),0.085,skin)
    sphere((0,0,-0.53),(0.255,0.15,0.36),jacket)
    tube((-0.24,0,-0.38),(-0.34,0,-0.94),0.075,jacket)
    tube((0.24,0,-0.38),(0.34,0,-0.94),0.075,jacket)
    sphere((-0.34,0,-0.95),(0.075,0.08,0.09),skin)
    sphere((0.34,0,-0.95),(0.075,0.08,0.09),skin)
    tube((-0.11,0,-0.84),(-0.12,0,-1.51),0.105,pants)
    tube((0.11,0,-0.84),(0.12,0,-1.51),0.105,pants)
    sphere((-0.12,0.085,-1.53),(0.13,0.21,0.065),shoes)
    sphere((0.12,0.085,-1.53),(0.13,0.21,0.065),shoes)
    vertices=np.array(vertices,float)
    faces=np.array(faces,int)
    return vertices, faces[:,0],faces[:,1],faces[:,2],colors

_AVATAR = _build_avatar_template()


def create_replay(d: pd.DataFrame, mode: str="3D", corners: np.ndarray|None=None,
                  target: np.ndarray|None=None, target_label: str="", avatar_scale:float=1.0,
                  cap:int=MAX_FRAMES) -> go.Figure:
    """Playback of recorded head motion, with optional reference and target overlay."""
    is3= mode.upper().startswith("3")
    x=d["Position.x"].to_numpy(float); y=d["Position.y"].to_numpy(float);z=d["Position.z"].to_numpy(float)
    t=d["lap_time_s"].to_numpy(float)
    indices=_frame_idx(len(d),cap)
    target=np.asarray(target,float) if target is not None else None
    if target is not None and target.shape!=(len(d),3):
        raise ValueError(f"target shape {target.shape} must be ({len(d)},3)")
    if corners is not None:
        dist, nearest=closest_reference(x,z,corners)
    else:
        dist, nearest=None,None
    overlay_on=d["overlay_on"].fillna(False).astype(bool).to_numpy()
    configs=d["overlay_config"].fillna("Unknown").tolist()
    fig=go.Figure()
    moving_idx=[]

    def line(xx, zz, hh=None, name="", color="#2A8A9C", width=3, dash="solid",show=True):
        if is3:
            return go.Scatter3d(x=xx,y=zz,z=hh,mode="lines",name=name,
                line=dict(color=color,width=width,dash=dash),showlegend=show,hoverinfo="skip")
        return go.Scatter(x=xx,y=zz,mode="lines",name=name,
            line=dict(color=color,width=width,dash=dash),showlegend=show,hoverinfo="skip")

    def point(px,pz,py=None, name="",color="#0D9488",size=8,show=True, symbol="circle"):
        if is3:
            return go.Scatter3d(x=[px],y=[pz],z=[py],mode="markers",name=name,
                marker=dict(size=size,color=color,symbol="circle"),showlegend=show,
                hovertemplate="X=%{x:.2f}<br>Z=%{y:.2f}<br>Y=%{z:.2f}<extra></extra>")
        return go.Scatter(x=[px],y=[pz],mode="markers",name=name,
            marker=dict(size=size,color=color,symbol=symbol,line=dict(color="white",width=1)),showlegend=show,
            hovertemplate="X=%{x:.2f}<br>Z=%{y:.2f}<extra></extra>")

    if corners is not None:
        close=np.vstack([corners,corners[0]])
        fig.add_trace(line(close[:,0],close[:,1],np.zeros(len(close)),"Measured track reference", "#475569",7))
        fig.add_trace(point(corners[0,0],corners[0,1],0,"Corner P0 (origin)","#334155",7))
        for j in range(1,4):
            fig.add_trace(point(corners[j,0],corners[j,1],0,f"Corner P{j}","#94A3B8",4,False))
    fig.add_trace(line(x,z,y,"Entire recorded headset path", "#7AA2B0",3,"dot"))
    # Segments recorded while overlay manager's state was ON.
    ox=[]; oz=[]; oh=[]
    for i in range(1,len(d)):
        if overlay_on[i-1] and overlay_on[i]:
            ox.extend([x[i-1],x[i],None]);oz.extend([z[i-1],z[i],None]);oh.extend([y[i-1],y[i],None])
    if ox:
        fig.add_trace(line(ox,oz,oh,"Path during overlay ON", "#F59E0B",7))
    path_idx=len(fig.data)
    fig.add_trace(line(x[:1],z[:1],y[:1],"Traversed path", "#0C8190",5))
    fig.add_trace(point(x[0],z[0],y[0],"Headset start", "#22C55E",6))
    fig.add_trace(point(x[-1],z[-1],y[-1],"Headset end", "#F43F5E",6))

    person_idx=len(fig.data)
    if is3:
        base,ii,jj,kk,colors=_AVATAR
        v=base*avatar_scale+np.array([x[0],z[0],y[0]])
        fig.add_trace(go.Mesh3d(x=v[:,0],y=v[:,1],z=v[:,2],i=ii,j=jj,k=kk,
                      facecolor=colors,flatshading=True,opacity=1,
                      name="3D person (orientation not recorded)",showlegend=True,
                      hovertemplate="Position replay avatar<br>Head orientation unavailable<extra></extra>"))
    else:
        fig.add_trace(point(x[0],z[0],name="Participant head position",color="#047857",size=15))

    target_idx=None
    if target is not None:
        target_idx=len(fig.data)
        a=target[0]
        fig.add_trace(point(a[0],a[2],a[1],target_label or "Capsule", "#E87912",13))

    connector_idx=None
    if corners is not None:
        connector_idx=len(fig.data)
        xx=[x[0],nearest[0,0]];zz=[z[0],nearest[0,1]]
        fig.add_trace(line(xx,zz,[0,0],"Horizontal deviation to reference", "#D946EF",6,"dash"))

    def title_for(i):
        state=d["overlay_on"].iloc[i]
        state_label = "UNKNOWN" if pd.isna(state) else ("ON" if bool(state) else "OFF")
        return (f"Headset position · {t[i]:.1f}s / {t[-1]:.1f}s · "
                f"Overlay {state_label} · {configs[i]}")

    frames=[]
    for number, idx in enumerate(indices):
        idx=int(idx)
        data=[line(x[:idx+1],z[:idx+1],y[:idx+1],"Traversed path", "#0C8190",5)]
        traces=[path_idx]
        if is3:
            v=_AVATAR[0]*avatar_scale+np.array([x[idx],z[idx],y[idx]])
            data.append(go.Mesh3d(x=v[:,0],y=v[:,1],z=v[:,2]))
        else:
            data.append(point(x[idx],z[idx],name="Participant head position",color="#047857",size=15))
        traces.append(person_idx)
        if target_idx is not None:
            a=target[idx]
            data.append(point(a[0],a[2],a[1],target_label or "Capsule", "#E87912",13))
            traces.append(target_idx)
        if connector_idx is not None:
            data.append(line([x[idx],nearest[idx,0]],[z[idx],nearest[idx,1]],[0,0],"Horizontal deviation to reference", "#D946EF",6,"dash"))
            traces.append(connector_idx)
        frames.append(go.Frame(name=f"frame_{number}",data=data,traces=traces,
                               layout=go.Layout(title=dict(text=title_for(idx)))))
    fig.frames=frames
    duration=max(40,int(1000*(t[-1]-t[0])/max(1,len(indices)-1)))
    steps=[]
    for j,idx in enumerate(indices):
        steps.append(dict(label=f"{t[idx]:.1f}", method="animate",
            args=[[f"frame_{j}"],dict(mode="immediate",frame=dict(duration=0,redraw=True),transition=dict(duration=0))]))
    fig.update_layout(
        title=title_for(0),height=685 if is3 else 590,
        margin=dict(l=5,r=5,t=64,b=10),
        paper_bgcolor="white",plot_bgcolor="white",
        legend=dict(orientation="h",yanchor="bottom",y=1.02,x=0,font=dict(size=11)),
        updatemenus=[dict(type="buttons",direction="left",showactive=False,
            x=.01,y=-.05,yanchor="top",buttons=[
                dict(label="▶ Play 1×",method="animate",args=[None,dict(
                    frame=dict(duration=duration,redraw=True),transition=dict(duration=0),fromcurrent=True,mode="immediate")]),
                dict(label="▶ 4×",method="animate",args=[None,dict(
                    frame=dict(duration=max(20,duration//4),redraw=True),transition=dict(duration=0),fromcurrent=True,mode="immediate")]),
                dict(label="Ⅱ Pause",method="animate",args=[[None],dict(
                    frame=dict(duration=0,redraw=True),transition=dict(duration=0),mode="immediate")])])],
        sliders=[dict(active=0,pad=dict(t=45,b=0),x=.19,len=.8,
            currentvalue=dict(prefix="Lap time: ",suffix=" s"),steps=steps)],
    )
    bounds=[x,z]
    if corners is not None:
        bounds=[np.r_[x,corners[:,0]],np.r_[z,corners[:,1]]]
    if target is not None:
        bounds=[np.r_[bounds[0],target[:,0][np.isfinite(target[:,0])]],
                np.r_[bounds[1],target[:,2][np.isfinite(target[:,2])]]]
    xxmin,xxmax=float(np.min(bounds[0])),float(np.max(bounds[0]))
    zzmin,zzmax=float(np.min(bounds[1])),float(np.max(bounds[1]))
    span_x=max(0.1,xxmax-xxmin);span_z=max(0.1,zzmax-zzmin)
    xpad=max(span_x*.10,.2);zpad=max(span_z*.10,.2)
    xr=[xxmin-xpad,xxmax+xpad];zr=[zzmin-zpad,zzmax+zpad]
    if is3:
        ymin=float(np.min(y-1.65*avatar_scale));ymax=float(np.max(y)+.5)
        if corners is not None:
            ymin=min(ymin,-.3);ymax=max(ymax,.3)
        fig.update_layout(scene=dict(
            xaxis=dict(title="Track X (local)",range=xr),
            yaxis=dict(title="Track Z (local)",range=zr),
            zaxis=dict(title="Height / local Y (exaggerated)",range=[ymin,ymax]),
            aspectmode="manual",aspectratio=dict(x=max(.08,span_x/max(span_x,span_z)),
                y=max(.08,span_z/max(span_x,span_z)),z=.32),
            camera=dict(eye=dict(x=1.45,y=1.55,z=1.1)),
            bgcolor="#F8FAFC"))
    else:
        fig.update_xaxes(title_text="Track X (local units)",range=xr)
        fig.update_yaxes(title_text="Track Z (local units)",range=zr,scaleanchor="x",scaleratio=1)
        fig.update_layout(xaxis=dict(showgrid=True),yaxis=dict(showgrid=True))
    return fig


def create_metric_figure(d: pd.DataFrame, corners: np.ndarray|None) -> go.Figure:
    """Reference deviation and event-state timeline, both with active intervals shaded."""
    t=d["lap_time_s"].to_numpy(float)
    fig=make_subplots(rows=2,cols=1,shared_xaxes=True,vertical_spacing=.1,
        row_heights=[.7,.3],subplot_titles=["Distance from reference trajectory","Overlay-manager visibility (not individual blink pulses)"])
    if corners is not None:
        deviation,_=closest_reference(d["Position.x"].to_numpy(float),d["Position.z"].to_numpy(float),corners)
        name="Headset horizontal distance to measured track centerline"
        fig.add_trace(go.Scatter(x=t,y=deviation,mode="lines",line=dict(color="#0D9488",width=2),name=name),row=1,col=1)
        fig.update_yaxes(title_text="Local units",row=1,col=1)
    elif "Deviation" in d:
        vals=pd.to_numeric(d["Deviation"],errors="coerce")
        vals=vals.where(vals>=0)
        fig.add_trace(go.Scatter(x=t,y=vals,mode="lines",line=dict(color="#94A3B8",width=2),
            name="Logged collider distance (3D; NOT lateral deviation)"),row=1,col=1)
        fig.update_yaxes(title_text="Logged 3D distance",row=1,col=1)
    else:
        fig.add_annotation(text="Enter measured track waypoints to calculate deviation",x=.5,y=.77,xref="paper",yref="paper",showarrow=False)
    vals=d["overlay_on"].map(lambda q: int(q) if pd.notna(q) else np.nan)
    fig.add_trace(go.Scatter(x=t,y=vals,mode="lines",line=dict(color="#C2410C",width=2,shape="hv"),
        name="Overlay ON (manager state)"),row=2,col=1)
    for start,stop in overlay_intervals(d):
        fig.add_vrect(x0=start,x1=stop,fillcolor="rgba(251,191,36,0.22)",line_width=0,row="all",col=1)
    fig.update_yaxes(tickvals=[0,1],ticktext=["Off","On"],range=[-.15,1.15],row=2,col=1)
    fig.update_xaxes(title_text="Seconds since lap Start",row=2,col=1)
    fig.update_layout(height=420,margin=dict(l=25,r=20,t=46,b=30),hovermode="x unified",
                      legend=dict(orientation="h",y=-.25))
    return fig
