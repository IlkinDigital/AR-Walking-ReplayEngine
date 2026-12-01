"""Integration + scientific integrity checks: python3 test_core.py"""
import numpy as np
import pandas as pd
from pathlib import Path
from core import (
    parse_csv,split_laps,lap_data,create_replay,create_metric_figure,
    overlay_intervals,overlay_summary,parse_corners,closest_reference,
    constant_speed_capsule,target_from_file,target_from_quest,
)

raw = ("Time,Position.x,Position.y,Position.z,Start/Stop\n"
       "23-59-59.900,0,1,0,Start,\n"
       "Time,Position.x,Position.y,Position.z,Start/Stop\n"
       "00-00-00.100,1,1,0,,\n"
       "00-00-00.300,2,1,0,Stop,\n").encode()
df,issues=parse_csv(raw)
assert len(df)==3,issues
assert round(df.elapsed_s.iloc[-1],3)==0.4
laps,w=split_laps(df)
assert len(laps)==1 and laps[0].complete
assert len(create_replay(lap_data(df,laps[0]),"3D").frames)==3

# State must propagate across lap boundaries even when no event occurs in the lap.
raw2=("Time,Position.x,Position.y,Position.z,Start/Stop,Flashing\n"
      "10-00-00.000,0,1,0,,BSOD70SquareBinocularStart\n"
      "10-00-01.000,0,1,1,Start,\n"
      "10-00-02.000,1,1,1,,\n"
      "10-00-03.000,1,1,0,Stop,\n"
      "10-00-04.000,0,1,0,,BSOD70SquareBinocularStop\n").encode()
df2,issues=parse_csv(raw2)
ld=lap_data(df2,split_laps(df2)[0][0])
assert overlay_summary(ld)['configuration']=='70° Square · Binocular · BSOD'
assert overlay_intervals(ld)==[(0.0,2.0)]
assert overlay_summary(ld)['events']==0  # all changes occurred outside lap

corners=parse_corners('0,0\n0,24\n8,24\n8,0')
assert corners.shape==(4,2)
dev,projection=closest_reference(np.array([0.,2.,8.]), np.array([12.,12.,24.]), corners)
assert np.allclose(dev,[0,2,0],atol=1e-6)
assert projection.shape==(3,2)
target=constant_speed_capsule(ld,corners,2.4384)
assert np.allclose(target[0],target[-1])
assert np.all(np.isfinite(target))
fig=create_replay(ld,"3D",corners=corners,target=target,target_label="SIMULATED",cap=50)
assert len(fig.frames)==len(ld)
assert any(trace.type=='mesh3d' for trace in fig.data)
assert any(trace.name=='Measured track reference' for trace in fig.data)
create_metric_figure(ld,corners).to_json()
create_replay(ld,"2D",corners=corners,target=target,cap=50).to_json()

# Future separate target data, using same clock/timebase.
target_raw=("Time,Target.x,Target.y,Target.z\n"
            "10-00-00.000,0,1,0\n10-00-02.000,2,1,2\n"
            "10-00-04.000,4,1,4\n").encode()
all_target,label=target_from_file(target_raw,df2)
assert np.allclose(all_target[2],[2,1,2])
assert np.allclose(all_target[1],[1,1,1])

# Real CSV from earlier stationary-headset pilot: exactly two laps, clean split.
sample=Path('/mnt/data/15-41-03.csv')
if sample.exists():
    df,issues=parse_csv(sample.read_bytes())
    laps,w=split_laps(df)
    assert len(laps)==2 and all(x.complete for x in laps)
    assert round(lap_data(df,laps[0]).lap_time_s.iloc[-1],1)==83.8
    assert overlay_summary(lap_data(df,laps[0]))['configuration'].startswith('30° Square')
    print('Real Quest recording:', [(x.label,len(lap_data(df,x))) for x in laps])
print('All replay and parser tests passed.')
