import ezdxf, json, time
from ezdxf.math import Matrix44
t=time.time()
doc=ezdxf.readfile("/mnt/project-files/15-Rabigh 2 IPP Expansion Project - Site Coordination layout 28-11-2026.dxf")
print('loaded',time.time()-t,flush=True)
out=[]
def walk(ins, top, depth=0):
    try: ents=list(ins.virtual_entities())
    except Exception as ex: return
    for e in ents:
        k=e.dxftype()
        if k in('TEXT','ATTRIB'):
            p=e.dxf.insert if not e.dxf.hasattr('align_point') or e.dxf.get('halign',0)==0 else e.dxf.align_point
            out.append((top, e.dxf.layer, e.dxf.text, round(p.x,3), round(p.y,3), round(e.dxf.get('height',0),3)))
        elif k=='MTEXT':
            p=e.dxf.insert; out.append((top, e.dxf.layer, e.plain_text(), round(p.x,3), round(p.y,3), round(e.dxf.get('char_height',0),3)))
        elif k=='INSERT' and depth<6:
            walk(e, top, depth+1)
for e in doc.modelspace():
    if e.dxftype()=='INSERT':
        if e.dxf.name.startswith('A$Ce7645317'): continue
        n0=len(out); walk(e, e.dxf.name)
        for a in e.attribs: out.append((e.dxf.name,a.dxf.layer,a.dxf.text,round(a.dxf.insert.x,3),round(a.dxf.insert.y,3),0))
    elif e.dxftype() in ('TEXT','MTEXT'):
        p=e.dxf.insert; out.append(('(model)',e.dxf.layer,e.plain_text() if e.dxftype()=='MTEXT' else e.dxf.text,round(p.x,3),round(p.y,3),0))
json.dump(out,open('texts.json','w'))
print('done',len(out),time.time()-t,flush=True)
