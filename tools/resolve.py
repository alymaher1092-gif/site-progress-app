import json,re,collections,pandas as pd
T=json.load(open('texts.json'))
ea,sv,et,gp,at,mh=pd.read_pickle('trk.pkl')
g,meta=pd.read_pickle('ea.pkl')
NETBLK={'Storm':'Storm Water Drainage','Oily':'Oily wastewater Network','Sea':'Sea Water Drainage','Sewage':'Sewage wastewater','Chemical':'Chemical wastewater Network','Raceways':'Gt Power Block Area Duct'}
lab=collections.defaultdict(list)
for blk,layer,txt,x,y,h in T:
    k=re.sub(r'\s+','',txt.strip().upper())
    if 0<len(k)<30: lab[k].append((blk,x,y))
UNITX={'11':(4965,5030),'12':(5030,5085),'13':(5085,5150)}
def region(net):
    m=re.search(r'(GT|HRSG)-(1[123])',net)
    if not m: return None
    x0,x1=UNITX[m.group(2)]
    return (x0,x1,9970,10095) if m.group(1)=='GT' else (x0,x1,9890,9972)
def blkkey(net):
    for k,v in NETBLK.items():
        if net.startswith(k): return v
def find(name,net,prefix=''):
    if not isinstance(name,str): return None
    n=re.sub(r'\(no label\)|\bSUMP\b','',name).strip()
    k=re.sub(r'\s+','',(prefix+n).upper())
    cands=lab.get(k,[])
    bk=blkkey(net); reg=region(net)
    c1=[c for c in cands if bk and c[0].startswith(bk)] or cands
    if reg: c1=[c for c in c1 if reg[0]<=c[1]<reg[1] and reg[2]<=c[2]<reg[3]]
    if len(c1)>=1: return [round(c1[0][1],2),round(c1[0][2],2)]
    return None
els={}
etrk=et.set_index('Element ID')
gpi=gp.set_index('Element ID')
stat=collections.Counter()
for r in meta.itertuples():
    eid,name,net,typ=r.eid,r.name,str(r.net),str(r.type)
    pos=None;line=None
    if net.startswith('Raceways'):
        unit=net.split('-')[1]
        if name.startswith('MH-'): pos=find(name.replace('MH-',''),net,prefix=f'{unit}M.H-')
        elif name.startswith('DB MH-'): pos=find(name[6:],net,prefix=f'{unit}M.H-')
        elif name.startswith('DB '):
            a,b=name[3:].split('/')
            pa=find(a,net,f'{unit}M.H-') if a!='0' else None; pb=find(b,net,f'{unit}M.H-')
            if pa and pb: line=[pa,pb]
            else: pos=pa or pb
    else:
        fr=to=None
        if eid in etrk.index:
            row=etrk.loc[eid]; 
            if isinstance(row,pd.DataFrame): row=row.iloc[0]
            fr,to=row['From'],row['To']
        if isinstance(fr,str) and isinstance(to,str) and not fr.startswith('?'):
            pa,pb=find(fr,net),find(to,net)
            if pa and pb: line=[pa,pb]
            else: pos=pa or pb
        else:
            pos=find(name,net)
        if not pos and not line and eid in gpi.index:
            gr=gpi.loc[eid]
            if isinstance(gr,pd.DataFrame): gr=gr.iloc[0]
            ref=gr['GT-13 reference']; unit=gr['Unit'][-2:]
            if isinstance(ref,str):
                dx=-55*(13-int(unit))
                net13=net.replace(f'GT-{unit}','GT-13')
                if str(gr['Kind'])=='Line':
                    f13,t13=find(str(gr['From']).replace(f'.{ {"11":5,"12":4}.get(unit,3)}','.3'),net13),None
                p=find(ref,net13)
                if p: pos=[round(p[0]+dx,2),p[1]]; stat['shifted']+=1
    stat['line' if line else 'point' if pos else 'none']+=1
    els[eid]={'eid':eid,'name':name,'net':net,'grp':str(r.grp),'type':typ,'pos':pos,'line':line}
print(stat)
none=[e for e in els.values() if not e['pos'] and not e['line']]
print(collections.Counter(e['type'] for e in none).most_common(15))
print([ (e['net'],e['name']) for e in none][:40])
json.dump(els,open('netels.json','w'))
