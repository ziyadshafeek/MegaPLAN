import json, pathlib, re
p = pathlib.Path('data/tools.json')
public = pathlib.Path('public/data/tools.json')
data = json.loads(p.read_text())
public_data = json.loads(public.read_text())
assert data == public_data, 'data/tools.json and public/data/tools.json must be identical'
assert len(data) >= 500
slugs = [x['slug'] for x in data]
titles = [x['title'] for x in data]
assert len(slugs) == len(set(slugs)), 'duplicate slugs'
assert len(titles) == len(set(titles)), 'duplicate titles'
for x in data:
    assert re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', x['slug'])
    assert x['status'] == 'live', f"{x['slug']} status must be live (got {x['status']})"
    assert x['processing'] in {'browser', 'server', 'hybrid'}
    assert x['title'] and x['category'] and x['description']
    assert not re.search(r'FreeToolForge|Agent Online Store|Hugging Face|TrOCR|\bNVIDIA\b|\bDeepSeek\b', x['description'], re.I), f"banned wording in {x['slug']}"
print(f'Registry OK: {len(data)} live tools')
