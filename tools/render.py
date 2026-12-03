import ezdxf, time, sys
from ezdxf.addons.drawing import Frontend, RenderContext, layout, config
from ezdxf.addons.drawing.pymupdf import PyMuPdfBackend
t=time.time()
doc=ezdxf.readfile("/mnt/project-files/15-Rabigh 2 IPP Expansion Project - Site Coordination layout 28-11-2026.dxf")
msp=doc.modelspace()
for e in list(msp):
    if e.dxftype()=='INSERT' and (e.dxf.name.startswith('A$Ce7645317')): msp.delete_entity(e)
n=0
for blk in doc.blocks:
    for e in list(blk):
        if e.dxftype() in ('MULTILEADER','MLEADER'):
            blk.delete_entity(e); n+=1
for e in list(msp):
    if e.dxftype() in ('MULTILEADER','MLEADER'): msp.delete_entity(e); n+=1
print('removed leaders',n)
print('loaded',time.time()-t,flush=True)
X0,Y0,X1,Y1=4520,9560,5910,10360
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
PXM=3
fig=plt.figure(figsize=((X1-X0)*PXM/100,(Y1-Y0)*PXM/100),dpi=100)
ax=fig.add_axes([0,0,1,1]); ax.set_axis_off()
ctx=RenderContext(doc)
cfg=config.Configuration(background_policy=config.BackgroundPolicy.WHITE, color_policy=config.ColorPolicy.BLACK, lineweight_scaling=0.3)
Frontend(ctx,MatplotlibBackend(ax),config=cfg).draw_layout(msp,finalize=True)
ax.set_xlim(X0,X1); ax.set_ylim(Y0,Y1); ax.set_aspect('auto')
print('drawn',time.time()-t,flush=True)
fig.set_size_inches((X1-X0)*PXM/100,(Y1-Y0)*PXM/100)
ax.set_position([0,0,1,1]); ax.set_xlim(X0,X1); ax.set_ylim(Y0,Y1)
fig.savefig('site.png',dpi=100,facecolor='white')
print('size1',flush=True)
# detailed power block at 12 px/m
BX0,BY0,BX1,BY1=4880,9880,5220,10100
ax.set_xlim(BX0,BX1); ax.set_ylim(BY0,BY1)
fig.set_size_inches((BX1-BX0)*12/100,(BY1-BY0)*12/100)
fig.savefig('block.png',dpi=100,facecolor='white')
print('done',time.time()-t,flush=True)
