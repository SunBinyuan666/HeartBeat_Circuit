from pathlib import Path
from collections import Counter
from zipfile import ZipFile
import csv,json,os,re
import openpyxl
os.chdir(Path(__file__).parent)
def read(name):
    r=json.loads(Path('evidence',name+'.json').read_text(encoding='utf8'))
    assert r['ok'] is True,name
    return r['value']
assert read('doctor')['connected'] and read('doctor')['versionMatch']
s,errors,board=read('verifySch')
p,violations,passed,planes=read('verifyBoard')
assert not errors and not violations and passed and planes==[['GND',15],['5V',16]]
assert s==p and len(s)==304
expected=json.loads(Path('nets.json').read_text())
assert {r:{i:n for i,n in v[2].items() if n} for r,v in s.items()}==expected
for i in range(256):
    code,model,m=s[f'D{i+1}']
    side=i%32//16+1
    assert code=='C130719' and m=={'1':f'K{side}_{i//32}','2':f'A{side}_{i%16}'}
for i in (1,2):
    code,_,m=s[f'U{i+1}']
    assert code=='C5444738' and m['26']==f'SCL{i}H' and m['27']==f'SDA{i}H'
    for j in range(16):assert m[str(25-j)]==f'A{i}_{j}'
    for j in range(8):assert m[str(j+2)]==f'K{i}_{j}'
for ext in ['eprj3','esch2','epcb2']:
    files=list(Path('提示符徽章').rglob('*.'+ext))
    assert len(files)==1 and files[0].stat().st_size>1000
for name,size in read('export').items():
    assert Path('exports',name).stat().st_size==size>0
with ZipFile('exports/Gerber.zip') as z:
    assert z.testzip() is None
    for ext in ['.G1','.G2','.GTL','.GBL','.GKO','.DRL']:
        assert any(f.endswith(ext) and len(z.read(f))>200 for f in z.namelist())
    outline=z.read('Gerber_BoardOutlineLayer.GKO')
    assert b'%MOMM*%' in outline and b'X9650000Y4950000D01' in outline
def rows(name):
    return list(openpyxl.load_workbook('exports/'+name+'.xlsx',read_only=True).active.values)[1:]
refs={}
for row in rows('BOM'):
    if not row[1]:continue
    names=row[3].split(',')
    assert row[1]==len(names) and re.fullmatch('C[0-9]+',row[8])
    for k in names:
        assert k not in refs and s[k][:2]==[row[8],row[6]]
        refs[k]=row[8]
coords=rows('PickAndPlace')
assert len(coords)==304 and set(r[0] for r in coords)==set(refs)==set(s)
for r in coords:
    x,y=[float(t.removesuffix('mm')) for t in r[3:5]]
    assert 0<x<96.5 and 0<y<49.5
    if r[0].startswith('D'):
        i=int(r[0][1:])-1
        assert abs(x-(115+115*(i%32))*.0254)<.001 and abs(y-(1840-120*(i//32))*.0254)<.001
stock=list(csv.DictReader(open('stock.csv',encoding='utf-8-sig')))
assert len(stock)==19 and Counter(refs.values())=={r['code']:int(r['qty']) for r in stock}
assert all(int(r['stock'])>=int(r['qty']) or r['code']=='C5444738' for r in stock)
for i in range(1,4):
    assert read('close'+str(i))['status']=='closed'
print('PASS: schematic, PCB, DRC, 304 placements, 256 LEDs, four copper layers, outline, 19 BOM codes, stock snapshot, three closed sessions')
