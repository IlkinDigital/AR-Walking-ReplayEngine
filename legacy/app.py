"""Streamlit UI for Quest LabChase replay v2.

Run: python3 -m streamlit run app.py
"""
import numpy as np
import pandas as pd
import streamlit as st

from core import (
    MAX_FRAMES, parse_csv, split_laps, lap_data, overlay_summary,
    parse_corners, closest_reference, constant_speed_capsule,
    target_from_quest, target_from_file,
    create_replay, create_metric_figure,
)

st.set_page_config(page_title="LabChase | Session Replay",page_icon="🥽",layout="wide")
st.markdown("""
<style>
.block-container { padding-top: 2rem; max-width: 1500px; }
div[data-testid="stMetric"] {background:#f6f9fc;border:1px solid #e3eaf2;padding:12px;border-radius:10px;}
</style>
""",unsafe_allow_html=True)
st.title("🥽 LabChase · Session Replay")
st.caption("Quest-recorded head position · Track-reference deviation · Overlay activation intervals · Optional / simulated capsule movement")

with st.sidebar:
    st.header("1 · Quest recording")
    quest_file=st.file_uploader("Upload Quest CSV",type=["csv"],key="quest")

if quest_file is None:
    st.info("Upload your LabChase CSV to start. This viewer does not require Quest headset orientation to replay position.")
    st.markdown("**Track coordinates:** The original CSV has headset positions relative to `Points[0]`, but does not contain the four corners. Add them in the sidebar after upload to see the ideal centerline and calculate actual horizontal deviation.")
    st.stop()

try:
    df, parse_issues=parse_csv(quest_file.getvalue())
    laps, lap_issues=split_laps(df)
except Exception as exc:
    st.error(f"Could not load Quest CSV: {exc}")
    st.stop()

with st.sidebar:
    selected=st.selectbox("Select lap",range(len(laps)),format_func=lambda j:laps[j].label)
    st.header("2 · Reference track")
    st.caption("Enter **4 X,Z waypoints**, in `Path.Points` order, relative to `Points[0]`. These are needed for valid path deviation.")
    if st.button("Load an illustrative 24 × 8 example",type="secondary",use_container_width=True):
        st.session_state["corners"]="0,0\n0,24\n8,24\n8,0"
        st.session_state["example_loaded"]=True
    corners_text=st.text_area("Four measured local coordinates (x,z); one per line",key="corners",placeholder="0,0\n...\n...\n...",height=115)
    illustrative=bool(st.session_state.get("example_loaded") and corners_text=="0,0\n0,24\n8,24\n8,0")
    if illustrative:
        st.warning("Example rectangle selected, NOT the measured track. Deviation numbers are illustrative.")
    try:
        corners=parse_corners(corners_text)
    except ValueError as exc:
        corners=None
        st.error(str(exc))
    if corners is None:
        st.info("No measured reference track yet. The recorded headset path will still replay.")
    st.header("3 · Capsule source")
    target_file=st.file_uploader("Optional capsule-position CSV",type=["csv"],key="target",help="Time,Target.x,Target.y,Target.z; exported from the same Quest clock and coordinate frame")
    existing,existing_label=target_from_quest(df)
    recorded_target=existing
    recorded_label=existing_label
    if target_file is not None:
        try:
            recorded_target, recorded_label = target_from_file(target_file.getvalue(),df)
            st.success("Recorded capsule data loaded.")
        except ValueError as exc:
            st.error(f"Capsule data could not be aligned: {exc}")
    if recorded_target is not None:
        target_choices=["Recorded capsule positions"]
        if corners is not None:
            target_choices.append("Simulated uniform-speed capsule (NOT recorded)")
        target_choices.append("Hide capsule")
    elif corners is not None:
        target_choices=["Simulated uniform-speed capsule (NOT recorded)","Hide capsule"]
    else:
        target_choices=["Hide capsule"]
    target_choice=st.selectbox("Target mode",target_choices)
    st.header("4 · Display")
    mode=st.radio("View",["3D","Top-down (X/Z)"],horizontal=True)
    avatar_scale=st.slider("Human avatar size (visual scale only)",0.5,3.5,1.3,0.1) if mode=="3D" else 1.0
    frame_cap=st.slider("Playback frames",50,180,MAX_FRAMES,10)

lap=laps[selected]
d=lap_data(df,lap)
summary=overlay_summary(d)
duration=float(d.lap_time_s.iloc[-1])

if recorded_target is not None and target_choice=="Recorded capsule positions":
    target=recorded_target[lap.start_idx:lap.stop_idx+1]
    target_label=recorded_label
elif target_choice.startswith("Simulated") and corners is not None:
    try:
        # Unity world units are often meters, but Points[0]-local values may be
        # scaled. The user is responsible for matching offset units to the CSV.
        target=constant_speed_capsule(d,corners,2.4384)
        target_label="SIMULATED capsule (constant speed; not recorded)"
    except ValueError as exc:
        target=None; target_label=""
        st.warning(f"Could not illustrate capsule: {exc}")
else:
    target=None;target_label=""

st.subheader(lap.label)
if summary["multiple"]:
    st.warning("Different overlay configurations were logged during this lap: " + ", ".join(summary["config_history"]))

cc=st.columns(5)
cc[0].metric("Duration",f"{duration:.2f} s")
cc[1].metric("Samples",f"{len(d):,}")
cc[2].metric("Overlay-active time",f"{summary['active_s']:.2f} s")
cc[3].metric("Overlay intervals",str(len(summary["intervals"])))
cc[4].metric("Lap markers","Complete" if lap.complete else "Incomplete")
st.markdown("**Assigned/logged overlay configuration:** " + summary["configuration"])
if summary["events"]==0 and summary["configuration"].startswith("Unknown"):
    st.warning("No overlay configuration can be recovered for this lap.")
elif summary["events"]==0:
    st.caption("No new overlay events were logged within this lap; configuration/state was carried forward from earlier markers in the Quest recording.")

if corners is not None:
    deviation,_=closest_reference(d["Position.x"].to_numpy(float),d["Position.z"].to_numpy(float),corners)
    qualifier="ILLUSTRATIVE ONLY" if illustrative else "from supplied waypoints"
    st.caption(f"Mean XZ reference deviation: **{deviation.mean():.3f} local units**; max: **{deviation.max():.3f}** ({qualifier}).")

if target is None:
    st.info("**Capsule cannot be located from this old CSV alone.** It logs the headset–capsule distance but no capsule coordinates. Supply recorded capsule poses or four track corners to display a clearly simulated target.")
elif target_choice.startswith("Simulated"):
    st.warning("**ORANGE CAPSULE IS SIMULATED, NOT RECORDED.** It follows the reference track at constant speed. LabChase uses random speed changes, so this is only an illustration of where the capsule might be, not evidence of its true position.")
if corners is None:
    st.warning("**No ground-truth/reference route supplied.** The graph shows the measured headset path only. The old `Deviation` field, when present, is 3D collider distance, not lateral deviation.")
elif illustrative:
    st.warning("The gray rectangle is an example, NOT the actual track. Replace the four corner coordinates before interpreting deviation.")

st.info("Yellow on the path/timeline indicates the **overlay manager was ON**. LabChase's existing CSV does not record individual flicker pulses or confirm whether the screen was flashing on each rendered frame.",icon="ℹ️")

fig=create_replay(d,mode=mode,corners=corners,target=target,target_label=target_label,
                  avatar_scale=avatar_scale,cap=frame_cap)
st.plotly_chart(fig,use_container_width=True)
st.caption("3D avatar is a person-shaped position marker; its body orientation, arms, and legs are illustrative because the Quest CSV has no recorded absolute head orientation or skeletal tracking. Vertical exaggeration is used for visibility.")

st.subheader("Deviation and overlay state")
st.plotly_chart(create_metric_figure(d,corners),use_container_width=True)
if summary["intervals"]:
    st.dataframe(pd.DataFrame([{"Overlay ON (lap s)":round(a,3),"Overlay OFF (lap s)":round(b,3),"Duration (s)":round(b-a,3)} for a,b in summary["intervals"]]),hide_index=True,use_container_width=True)

with st.expander("Inspect data and export",expanded=False):
    fields=[c for c in ("Time","lap_time_s","Position.x","Position.y","Position.z","Distance","Deviation","Flashing","Start/Stop","overlay_config","overlay_on","overlay_event") if c in d]
    st.dataframe(d[fields],use_container_width=True)
    left,right=st.columns(2)
    with left:
        st.download_button("Download selected lap CSV",d.to_csv(index=False).encode(),
                           file_name=f"quest_lap_{selected+1}.csv",mime="text/csv")
    with right:
        html=fig.to_html(full_html=True,include_plotlyjs=True)
        st.download_button("Download standalone interactive HTML",html.encode("utf-8"),
                           file_name=f"quest_lap_{selected+1}_replay.html",mime="text/html")
