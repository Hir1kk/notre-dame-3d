"""LDraw-модель 21061 + официальный PDF -> src/model.json и src/model.bin.

  py tools/build_model.py <model.ldr> <complete.zip> <ldrawunf.zip> <21061.pdf>
"""
import sys, re, json, zipfile, struct, collections
from functools import lru_cache
import numpy as np
from names_ru import PARTS, COLORS, title_ru, build_ru

LDR, Z1, Z2, PDF = sys.argv[1:5]

# ---------- модель ----------
files, cur = {}, None
for ln in open(LDR, encoding='utf-8-sig'):
    ln = ln.strip()
    m = re.match(r'0 FILE (.+)', ln)
    if m: cur = m[1].strip().lower(); files[cur] = []; continue
    if cur and ln: files[cur].append(ln)

def parse_steps(name):
    out, c, rot = [], None, None
    new = lambda: dict(ops=[], com=[], rot=None)
    c = new()
    for l in files[name]:
        t = l.split(None, 14)
        if t[0] == '1':
            c['ops'].append(('p', int(t[1]), np.array([float(x) for x in t[2:14]]), t[14].lower()))
        elif t[0] == '0' and len(t) > 1:
            if t[1] in ('STEP', 'ROTSTEP'):
                if t[1] == 'ROTSTEP':
                    rot = None if t[2] == 'END' else [float(t[2]), float(t[3]), float(t[4]), t[5]]
                c['rot'] = rot; out.append(c); c = new()
            elif t[1] == 'BUFEXCHG': c['ops'].append(('b', t[2], t[3]))
            elif t[1] == '//': c['com'].append(l[5:])
    if any(o[0] == 'p' for o in c['ops']): c['rot'] = rot; out.append(c)
    return [s for s in out if any(o[0] == 'p' for o in s['ops'])]

STEPS = {f: parse_steps(f) for f in files}

def mat(a):  # LDraw x y z a..i -> 4x4
    m = np.eye(4); m[:3, 3] = a[:3]; m[:3, :3] = a[3:].reshape(3, 3); return m

# ---------- геометрия деталей ----------
zs = [(zipfile.ZipFile(Z1), 'ldraw/'), (zipfile.ZipFile(Z2), '')]
ix = [{n.lower(): n for n in z.namelist()} for z, _ in zs]
@lru_cache(None)
def text(n):
    n = n.lower().replace('\\', '/')
    for (z, pre), i in zip(zs, ix):
        for d in ('parts/', 'p/'):
            if pre + d + n in i: return z.read(i[pre + d + n]).decode('utf-8', 'replace').splitlines()
    raise KeyError(n)

@lru_cache(None)
def mesh(n):
    """tris [(color, 3x3)], edges [(2x3)], smooth [(2x3)] — обход граней приведён к CCW"""
    T, E, S = [], [], []
    ccw, inv = True, False
    for ln in text(n):
        t = ln.split()
        if not t: continue
        if t[0] == '0':
            if 'BFC' in t:
                if 'INVERTNEXT' in t: inv = True
                if 'CW' in t: ccw = False
                if 'CCW' in t: ccw = True
            continue
        if t[0] == '1':
            m = mat(np.array([float(x) for x in t[2:14]])); R, p = m[:3, :3], m[:3, 3]
            t2, e2, s2 = mesh(' '.join(t[14:]))
            flip = (np.linalg.det(R) < 0) != inv
            c = int(t[1], 0)
            for cc, tri in t2:
                q = tri @ R.T + p
                T.append((c if cc == 16 else cc, q[::-1] if flip else q))
            E += [e @ R.T + p for e in e2]; S += [e @ R.T + p for e in s2]
            inv = False; continue
        v = np.array([float(x) for x in t[2:]]) if t[0] in '2345' else None
        if t[0] == '2': E.append(v[:6].reshape(2, 3))
        elif t[0] == '5': S.append(v[:6].reshape(2, 3))
        elif t[0] in '34':
            k = int(t[0]); q = v[:3 * k].reshape(k, 3)
            if not ccw: q = q[::-1]
            T.append((int(t[1], 0), q[[0, 1, 2]]))
            if k == 4: T.append((int(t[1], 0), q[[0, 2, 3]]))
        inv = False
    return T, E, S

key = lambda p: (round(p[0] * 20), round(p[1] * 20), round(p[2] * 20))
ek = lambda a, b: (a, b) if a < b else (b, a)

def bake(n):
    """сглаживаем нормали только через условные линии LDraw и копланарные стыки"""
    T, E, S = mesh(n)
    smooth = {ek(key(a), key(b)) for a, b in S}
    tris = []
    for c, q in T:
        nn = np.cross(q[1] - q[0], q[2] - q[0]); L = np.linalg.norm(nn)
        if L > 1e-6: tris.append((c, q, nn, nn / L, [key(x) for x in q]))
    par = list(range(len(tris) * 3))
    def find(a):
        while par[a] != a: par[a] = par[par[a]]; a = par[a]
        return a
    byedge = collections.defaultdict(list)
    for i, (_, _, _, _, k) in enumerate(tris):
        for a in range(3): byedge[ek(k[a], k[(a + 1) % 3])].append((i, a, (a + 1) % 3))
    for e, lst in byedge.items():
        for x in range(len(lst) - 1):
            for y in range(x + 1, len(lst)):
                i, a, b = lst[x]; j, c, d = lst[y]
                dot = tris[i][3] @ tris[j][3]
                if (e in smooth and dot > .3) or dot > .999:
                    ki, kj = tris[i][4], tris[j][4]
                    for u in (a, b):
                        for w in (c, d):
                            if ki[u] == kj[w]: par[find(i * 3 + u)] = find(j * 3 + w)
    acc = collections.defaultdict(lambda: np.zeros(3))
    for i, t in enumerate(tris):
        for a in range(3): acc[find(i * 3 + a)] += t[2]
    groups = {}
    for i, (c, q, _, fn, k) in enumerate(tris):
        vm, V, N, I = groups.setdefault(c, ({}, [], [], []))
        for a in range(3):
            v = acc[find(i * 3 + a)]; L = np.linalg.norm(v); v = v / L if L > 1e-9 else fn
            kk = (k[a], tuple(np.round(v * 60).astype(int)))
            if kk not in vm: vm[kk] = len(V); V.append(q[a]); N.append(v)
            I.append(vm[kk])
    ed = {ek(key(a), key(b)): (a, b) for a, b in E}
    return {c: g[1:] for c, g in groups.items()}, list(ed.values())

blob = bytearray()
def put(arr, t):
    while len(blob) % 4: blob.append(0)
    o = len(blob); b = np.asarray(arr, dtype=t).tobytes(); blob.extend(b); return [o, len(b) // np.dtype(t).itemsize]

pid, parts = {}, []
def part(n):
    if n in pid: return pid[n]
    G, ed = bake(n)
    allv = np.concatenate([np.array(g[0]) for g in G.values()])
    s = float(max(np.abs(allv).max(), np.abs(np.array(ed)).max() if ed else 0)) / 32767
    gs = []
    for c, (V, N, I) in G.items():
        gs.append(dict(c=c, v=put(np.round(np.array(V) / s), 'int16'), n=put(np.round(np.array(N) * 127), 'int8'),
                       i=put(I, 'uint16' if len(V) < 65536 else 'uint32'), w=len(V) >= 65536))
    parts.append(dict(id=n[:-4], name=PARTS[n[:-4]], s=s, g=gs, e=put(np.round(np.array(ed).reshape(-1) / s), 'int16') if ed else None,
                      bb=[*allv.min(0).round(2).tolist(), *allv.max(0).round(2).tolist()]))
    pid[n] = len(parts) - 1
    return pid[n]

# ---------- экземпляры и кадры ----------
inst = []  # (part, color, 12 floats)
def emit(f, M, col):
    """раскладывает подмодель в плоский список деталей"""
    for st in STEPS[f]:
        for o in st['ops']:
            if o[0] == 'p':
                c = col if o[1] == 16 else o[1]; m = M @ mat(o[2])
                if o[3] in files: emit(o[3], m, c)
                else: inst.append((part(o[3]), c, m[:3].reshape(-1)))

def merge(r):
    r = sorted([list(x) for x in r if x[1] > x[0]]); o = []
    for a in r:
        if o and a[0] <= o[-1][1]: o[-1][1] = max(o[-1][1], a[1])
        else: o.append(a)
    return o
is_sub = lambda f: 'sub.ldr' in f
pfx = lambda f: int(re.match(r't?(\d{3})', f)[1])
title = lambda f: title_ru(re.sub(r'\s*(sub-)?assy.*', '', files[f][0][2:]))

cache = {}
def play(f, col=0):
    """проигрывает файл: для каждого шага видимые/новые диапазоны, детали, подмодели"""
    if (f, col) in cache: return cache[f, col]
    out, state, buf = [], [], {}
    for st in STEPS[f]:
        nw, own, subs, built = [], collections.Counter(), collections.Counter(), collections.Counter()
        flags = []
        for o in st['ops']:
            if o[0] == 'b':
                if o[2] == 'STORE': buf[o[1]] = list(state)
                else: state = list(buf.get(o[1], [])) if o[1] != 'Z' else []; flags.append(o[1])
            else:
                a = len(inst); c = col if o[1] == 16 else o[1]
                if o[3] in files:
                    emit(o[3], mat(o[2]), c)
                    if f != 'main.ldr' or not is_sub(o[3]): subs[o[3], c] += 1
                    elif pfx(o[3]) == len(out) + 1: built[o[3]] += 1
                else:
                    inst.append((part(o[3]), c, mat(o[2])[:3].reshape(-1)))
                    if o[3] != '2430.dat': own[(pid[o[3]], c)] += 1  # петля = 2429 + 2430, это одна деталь
                r = [a, len(inst)]; state.append(r)
                if not (f == 'main.ldr' and is_sub(o[3]) and pfx(o[3]) != len(out) + 1): nw.append(r)
        out.append(dict(vis=merge(state), nw=merge(nw), own=own, subs=subs, built=built, rot=st['rot'], com=st['com'], flags=flags))
    cache[f, col] = out
    return out

main = play('main.ldr')
frames, total = [], [collections.Counter() for _ in range(len(main) + 1)]
pl = lambda c: [[p, k, q] for (p, k), q in sorted(c.items(), key=lambda x: (x[0][1], parts[x[0][0]]['name']))]

def callouts(subs, step, q_all, path):
    for (f, c), q in subs.items():
        ss = play(f, c)
        for i, s in enumerate(ss):
            callouts(s['subs'], step, q_all * q, path + [title(f)])
            for k, v in s['own'].items(): total[step][k] += v * q * q_all
            frames.append(dict(s=step, t=title(f), up=path, i=i + 1, n=len(ss), q=q, Q=q * q_all, vis=s['vis'], nw=s['nw'],
                               parts=pl(s['own']), subs=[[title(x[0]), y] for x, y in s['subs'].items()], rot=s['rot']))

# сборка «отдельно»: от очистки буфера (Z) до установки узла
build, stack = {}, []
for n, s in enumerate(main, 1):
    if s['built']:
        for f, q in s['built'].items():
            b = stack.pop(); b.update(end=n, q=q); build[b['a']] = b
    if 'Z' in s['flags']:
        nm = [c for c in s['com'] if 'sub-build' in c][0]
        stack.append(dict(a=n, t=build_ru(nm.strip('~ ').replace(' sub-build', ''))))
# шаг 355 ставит временную копию узла (t355…), она тоже помечена built
assert not stack, stack
blds = sorted(build.values(), key=lambda b: b['a'])

def inside(n):  # самый внутренний узел + общий множитель
    bs = [b for b in blds if b['a'] <= n < b['end']]; m = 1
    for b in bs: m *= b['q']
    return bs, m

for n, s in enumerate(main, 1):
    bs, mul = inside(n)
    callouts(s['subs'], n, 1, [])
    for k, v in s['own'].items(): total[n][k] += v
    f = dict(s=n, vis=s['vis'], nw=s['nw'], parts=pl(s['own']), subs=[[title(x[0]), y] for x, y in s['subs'].items()], rot=s['rot'])
    if s['built']: f['place'] = [[next(b['t'] for b in blds if b['end'] == n), sum(s['built'].values())]]
    if bs: f['b'] = [blds.index(b) for b in bs]
    frames.append(f)
for fr in frames:
    if 'b' not in fr:
        bs, _ = inside(fr['s'])
        if bs: fr['b'] = [blds.index(b) for b in bs]

# ---------- PDF: страницы, пакеты, сверка ----------
import pymupdf
doc = pymupdf.open(PDF); page_of, bags_at, pdfqty, last = {}, {}, {}, 0
for p in range(5, 288):
    st, bg, q = set(), set(), {}
    for b in doc[p].get_text('dict')['blocks']:
        for l in b.get('lines', []):
            for s in l['spans']:
                t, z = s['text'].strip(), s['size']
                if t.isdigit() and round(z) == 26: st.add(int(t))
                if t.isdigit() and z > 30 and t != '0': bg.add(int(t))
                if re.fullmatch(r'\d+x', t) and round(z) == 8: q[(round(s['bbox'][0]), round(s['bbox'][1]))] = int(t[:-1])
    good = set()  # номера шагов идут строго подряд, остальное — надписи на рисунках
    for x in sorted(st):
        if x == last + 1: last = x; good.add(x); page_of[x] = p + 1
    st = good
    if st: pdfqty[p + 1] = (sorted(st), sum(q.values()))
    if bg: bags_at[p + 1] = sorted(bg)
bags = []
pages = sorted(page_of.items())
for p, bg in sorted(bags_at.items()):
    bags.append(dict(b=bg, s=next(s for s, q in pages if q >= p), p=p))
phase = {}
for n, s in enumerate(main, 1):
    for c in s['com']:
        m = re.match(r'~ Phase ([\d &]+) ~', c)
        if m: phase[n] = [int(x) for x in m[1].split('&')]
pdfm = {b['s']: b['b'] for b in bags}
print('пакеты PDF == фазы модели:', pdfm == phase); 
if pdfm != phase: print({k: (pdfm.get(k), phase.get(k)) for k in set(pdfm) | set(phase) if pdfm.get(k) != phase.get(k)})
bad = []
for p, (st, q) in pdfqty.items():
    ours = [sum(total[x].values()) * m for x in st for m in [1]]
    if sum(ours) != q: bad.append((p, st, q, sum(ours), inside(st[0])[1]))
print('страниц сверено', len(pdfqty), 'расхождений', len(bad), bad)
fin = sum(parts[x[0]]['id'] != '2430' for a, b in main[-1]['vis'] for x in inst[a:b]); print('деталей в финале', fin)
acc = collections.Counter()
for n in range(1, len(main) + 1):
    for k, v in total[n].items(): acc[k] += v * inside(n)[1]
print('сумма по шагам', sum(acc.values()))
fc = collections.Counter((p, c) for a, b in main[-1]['vis'] for p, c, _ in inst[a:b] if parts[p]['id'] != '2430')
print('разница состав', [(parts[k[0]]['id'], k[1], acc[k], fc[k]) for k in set(acc) | set(fc) if acc[k] != fc[k]])

nI = len(inst)
ins = dict(p=put([x[0] for x in inst], 'uint16'), c=put([list(COLORS).index(x[1]) for x in inst], 'uint8'),
           m=put(np.array([x[2] for x in inst]), 'float32'))
json.dump(dict(parts=parts, inst=ins, count=nI, colors=[dict(code=k, **v) for k, v in COLORS.items()], frames=frames,
               builds=[dict(a=b['a'], end=b['end'], q=b['q'], t=b['t']) for b in blds], bags=bags,
               pages=[page_of[i] for i in range(1, len(main) + 1)],
               tot=[pl(t) for t in total[1:]]),
          open('src/model.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
open('src/model.bin', 'wb').write(blob)
tri = sum(sum(g['i'][1] for g in parts[x[0]]['g']) / 3 for a, b in main[-1]['vis'] for x in inst[a:b])
print('видов', len(parts), 'экземпляров', nI, 'кадров', len(frames), 'МБ', len(blob) / 1e6, 'треугольников в финале', int(tri))
