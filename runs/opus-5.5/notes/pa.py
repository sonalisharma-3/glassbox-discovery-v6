import re,sys
t=open('/tmp/gb-v6-work/opus-5.5/notes/tmp_snap.yml').read()
t=re.sub(r'\[ref=[^]]*\]','',t)
g=lambda k: (re.search(r'generic : '+k+r'\n\s*- strong : "?([^"\n]*)',t) or [None,None])[1]
tn=re.search(r'Tracking number (\w+)',t)
rows=re.findall(r'- row :\n((?:\s+- cell[^\n]*\n)+)',t)
dec=[ [c.strip() for c in re.findall(r'cell "?([^"\n]*)"?',r)] for r in rows]
print(tn and tn[1], g('Plan'), g('Urgency'), g('Sent'), dec[:3])
