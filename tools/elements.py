import json,re,collections
msp=json.load(open('msp.json'))
acts=json.load(open('app/data/activities.json'))['activities']
# (regex on block name, P6 building, area kind) ; kind: 'GT' unit area, 'HRSG' unit area, or fixed area name
RULES=[
 (r'^GAS TURBINE FOUNDATION','Gas Turbine and Generator','GT'),
 (r'^Power control center','PCC','GT'),(r'^PCC$','PCC','GT'),
 (r'^GENERATOR TRANSFORMER \(GT\)','GSUT','GT'),
 (r'^UNIT AUXILIARY TRANSFORMER \(GT\)','UAT','GT'),
 (r'^Structure for GT GCB','GCB','GT'),
 (r'^SFC SEE package','SFC -SEE Crossover','GT'),
 (r'^Gt Exhaust Bypass Stack','Bypass Stack','GT'),
 (r'^Gas turbine air intake','Air Intake','GT'),
 (r'^COMPRESSOR WASH SKID','Compressor Wash Skid','GT'),
 (r'^CONTROL OIL SKID','Control Oil Skid','GT'),
 (r'^ROTOR AIR COOLER','Rotor Air Cooler','GT'),
 (r'^FIRE PROTECTION EQUIPMENT','Fire Protection Equipment','GT'),
 (r'^SFC transformer','SFC Transformer','GT'),
 (r'^SEE transformer','SEE Transformer','GT'),
 (r'^GT LUBE OIL','Lube Oil','GT'),
 (r'^AIR COMPRESSOR Skid','Air Compressor Skid','GT'),
 (r'^GT auxiliaries Piping','GT auxiliaries','GT'),
 (r'^FUEL OIL PUMP SKID','Fuel Oil Skids','GT'),
 (r'^GT IPB Supports','IPB','GT'),
 (r'^FALSE STARTUP TANK','False Start up','GT'),
 (r'^Structure for LV Aux\. power transformer','LV.PCC','GT'),
 (r'^Neutral Earthing Resistor','Neutral Earthing Resistor','GT'),
 (r'^EVAPORATIVE COOLER TANK','Evaporative','GT'),
 (r'^GIS compartment support for GT','GIS','GT'),
 (r'^Gas Turbine Unit Electrical Container - Foundation','Unit Electrical Container','GT'),
 (r'^Nox Water','Nox','GT'),
 (r'^Outdoor Auxiliary Transformer - for Unit','Out door transformer','GT'),
 (r'^FG PREHEATING','Gt Fuel Gas Preheating','GT'),
 (r'^FUEL GAS FILTER','FUEL GAS FILTER','GT'),
 (r'^Gt Condensate Tank','GT-Condensate Tank','GT'),
 (r'^Fg Purge Compressor','Air Receiver Tank','GT'),
 (r'^Piping sleepers for GT','Sleepers','GT'),
 (r'^Structure for Pipe bridge 1[123]UHY','Pipe Bridge','GT'),
 (r'^Structure for cable bridge','Cable Rack Bridge','ALLGT'),
 (r'^HRSG - Rev','Heat Recovery Steam Generator','HRSG'),
 (r'^HRSG Auxiliares','HRSG AUXILIARY','HRSG'),
 (r'^HRSG electrical Container - Foundation','HRSG Electrical Container','HRSG'),
 (r'^Blowdown Tank','Below down tank','BDT'),
 (r'^Structure for Pipe bridge 11-12-13UEY - Rev','Pipe bridge UHY','ALLHRSG'),
 (r'^Structure for Pipe bridge 10UHY','Pipe bridge UHY','Steam Area'),
 (r'^STEAM TURBINE','Steam Turbine','Steam Area'),
 (r'^CONDENSATE WATER PUMPS','Condensate Water Pumps','Steam Area'),
 (r'^GENERATOR TRANSFORMER \(ST\)','GSUT','Steam Area'),
 (r'^GIS compartment support for ST','GSUT','Steam Area'),
 (r'^Structure for ST GCB','GCB','Steam Area'),
 (r'^UNIT AUXILIARY TRANSFORMER \(ST\)','UAT','Steam Area'),
 (r'^COOLING TOWER','COOLING','CT'),
 (r'^Fire Brigade Building - Foundation','Fire Brigade Building','Admin'),
 (r'^Common Electrical Building-02 - Foundation','Electrical Building Common','Common'),
 (r'^Outdoor AUXILIARY TRANSFORMER - for CC-02','LV Auxiliary Transformer','Common'),
]
def unit(bb):
    cx=(bb[0]+bb[2])/2
    for u,(a,b) in {'11':(4970,5035),'12':(5025,5090),'13':(5080,5145)}.items():
        pass
    if 4965<=cx<5030: return '11'
    if 5030<=cx<5085: return '12'
    if 5085<=cx<5150: return '13'
    return None
idx=collections.defaultdict(list)
for a in acts: idx[(a['a'],a['b'])].append(a['id'])
els=[];unmatched=collections.Counter()
for d in msp:
    if d['type']!='INSERT' or 'bb' not in d: continue
    name=d['name']; bb=d['bb']
    w,h=bb[2]-bb[0],bb[3]-bb[1]
    rule=next((r for r in RULES if re.search(r[0],name,re.I)),None)
    if not rule:
        if w<120 and h<120: unmatched[name]+=1
        continue
    _,bld,kind=rule; u=unit(bb); ids=[]
    label=re.sub(r'\s*-\s*Rev.*$|\s*-\s*REV.*$','',name).strip()
    if kind=='GT':
        if not u: continue
        area=f'GT-{u} Area'; ids=[i for i in idx[(area,bld)]]; label=f'{label} · GT-{u}'
    elif kind=='HRSG':
        if not u: continue
        area=f'HRSG-{u} Area'; ids=idx[(area,bld)]; label=f'{label} · HRSG-{u}'
    elif kind=='BDT':
        if not u: continue
        area='HRSG-13 Area'; ids=[i for i in idx[(area,bld)] if i.startswith(f'MJCS{u}.')]; label=f'{label} · Unit {u}'
    elif kind=='ALLGT':
        area='GT'; ids=sum((idx[(f'GT-{x} Area',bld)] for x in '111213' and ['11','12','13']),[])
    elif kind=='ALLHRSG':
        area='HRSG'; ids=sum((idx[(f'HRSG-{x} Area',bld)] for x in ['11','12','13']),[])
    elif kind=='CT':
        blk='Cooling Tower -Block10' if (bb[0]+bb[2])/2<5150 else 'Cooling Tower -Block 20'
        area='Cooling Tower Area'; bld=blk; ids=idx[(area,blk)]; label=blk
    else:
        area=kind; ids=idx[(area,bld)]
    els.append({'id':f'E{len(els)+1}','label':label,'area':area,'building':bld,'bb':bb,'ids':ids})
print(len(els), sum(1 for e in els if not e['ids']))
for e in els:
    if not e['ids']: print('NOIDS',e['label'],e['area'],e['building'])
print('unmatched small blocks:',unmatched.most_common())
covered=set(i for e in els for i in e['ids']); print('activities linked',len(covered),'of',len(acts))
json.dump({'bounds':[4520,9560,5910,10360],'elements':els},open('elements.json','w'))
