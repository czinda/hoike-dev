#!/usr/bin/env python3
"""Regenerate the runbook pages from docs/operations.md of a hoike checkout.

Usage: python3 scripts/sync-runbook.py <path to hoike checkout at the release tag> <tag>

Each numbered section of the runbook becomes (part of) a page under
src/content/docs/operate/runbook/, keeping that page's front matter. Section
references become links, and docs/ file names link to the repository at <tag>.
The start page keeps its hand-written introduction; only "Not covered here" is
replaced. Read the diff afterwards: a new numbered section needs a row in RB.
"""
import re,sys,os
SRC=os.path.join(sys.argv[1],'docs/operations.md'); TAG=sys.argv[2]
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'../src/content/docs/operate/runbook')
RB={1:('outage-budget',),2:('topologies',),3:('topologies',),4:('bringing-a-ca-online',),5:('steady-state',),6:('steady-state',),
7:('failure-triage',),10:('failure-triage',),8:('backup-and-restore',),9:('upgrade',),11:('rotation',),12:('capacity',),13:('air-gap',),14:('sharp-edges',),15:('index',)}
def gslug(t):
    t=re.sub(r'`','',t); t=re.sub(r'\[([^\]]*)\]\([^)]*\)',r'\1',t)
    out=''
    for c in t.strip().lower():
        if c.isalnum() or c in '-_': out+=c
        elif c==' ': out+='-'
    return out
lines=open(SRC).read().split('\n')
secs=[]; cur=None; incode=False
for l in lines:
    if l.startswith('```'): incode=not incode
    m=None if incode else re.match(r'## (\d+)\. (.*)',l)
    if m: cur=[int(m.group(1)),m.group(2),[]]; secs.append(cur)
    elif cur: cur[2].append(l)
count={}
for n,t,_ in secs: count[RB[n][0]]=count.get(RB[n][0],0)+1
def fm(slug):
    s=open(f'{OUT}/{slug}.md').read(); return s[:s.index('\n---\n',4)+5]
ptitle={}
for slug in count:
    ptitle[slug]=re.search(r'title: "(.*)"',fm(slug)).group(1)
target={}
for n,t,_ in secs:
    slug=RB[n][0]
    if slug=='index': target[n]=('Not covered here','/operate/runbook/#not-covered-here')
    elif count[slug]>1: target[n]=(t,f'/operate/runbook/{slug}/#{gslug(t)}')
    else: target[n]=(ptitle[slug],f'/operate/runbook/{slug}/')
def conv(text):
    out=[]; incode=False
    for l in text:
        if l.startswith('```'): incode=not incode
        if not incode:
            def sub(m):
                n=int(m.group(1))
                if n not in target: return m.group(0)
                return f'[{target[n][0]}]({target[n][1]})'
            l=re.sub(r'(?<!RFC \d{4} )§(\d{1,2})(?![\d.]*\d)',sub,l)
            l=re.sub(r'`(docs/[A-Za-z0-9/._-]+\.md)`',r'[`\1`](https://github.com/czinda/hoike/blob/'+TAG+r'/\1)',l)
        out.append(l)
    return out
pages={}
for n,t,body in secs:
    slug=RB[n][0]
    while body and body[-1].strip() in ('','---'): body.pop()
    while body and body[0].strip()=='': body.pop(0)
    multi=count[slug]>1 or slug=='index'
    res=[]
    if multi: res+=[f'## {t}','']
    incode=False
    for l in body:
        if l.startswith('```'): incode=not incode
        if not incode and not multi and re.match(r'#{3,6} ',l): l=l[1:]
        res.append(l)
    pages.setdefault(slug,[]) ; pages[slug]+=conv(res)+['']
for slug,body in pages.items():
    if slug=='index':
        s=open(f'{OUT}/index.md').read()
        i=s.index('## Not covered here')
        open(f'{OUT}/index.md','w').write(s[:i]+'\n'.join(body).rstrip()+'\n')
    else:
        head=fm(slug); open(f'{OUT}/{slug}.md','w').write(head+'\n'+'\n'.join(body).rstrip()+'\n')
    print(slug,len(body))
