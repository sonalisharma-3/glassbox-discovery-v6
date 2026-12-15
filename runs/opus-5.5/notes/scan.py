import re,sys
s=open('notes/tmp_snap.yml').read()
print(re.findall(r'Showing \d+ of \d+',s)[:1])
rows=re.findall(r'row (?:\[selected\] )?\[ref=(\w+)\][^\n]*\n\s*- cell "(\d{4}-\d\d-\d\d)"[^\n]*\n[^\n]*\n[^\n]*\n\s*- \'?cell "([^"]+)"',s)
print('rows',len(rows), 'range', rows[-1][1] if rows else None, rows[0][1] if rows else None)
pat=sys.argv[1] if len(sys.argv)>1 else r'pleural|ascit|peritoneal|fluid'
for ref,d,desc in rows:
    if re.search(pat,desc,re.I): print(ref,d,desc[:100])
