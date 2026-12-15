// orders.search_catalogue — read-only lookup in the platform's coded catalogue (GET /api/catalog).
// The EHR's coded pickers (Add problem, + Add Order) accept ONLY an exact option string, and their
// datalist options are invisible to assistive snapshots. This tool returns those exact strings, built
// the same way the chart screen builds them, or states plainly that an item is NOT in the catalogue
// (so it cannot be recorded through that picker) together with the nearest entries.

const bare = (s = '') => String(s).replace(/\./g, '').toUpperCase().trim();
const words = (s = '') => String(s).toLowerCase().replace(/[^a-z0-9.\- ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1);
const STOP = new Set(['the', 'and', 'with', 'without', 'unspecified', 'other', 'cpt', 'loinc', 'site', 'type']);

/** Build the picker entries exactly as the chart screen does (labels are what the picker accepts). */
export function entries(cat) {
  const out = [];
  for (const x of cat.problems || []) out.push({ kind: 'problem', picker: 'Chart > Problems > Add problem', label: `${x.code} ${x.name}`, code: x.code, code_system: 'ICD-10-CM', name: x.name });
  const order = (x, label, category) => out.push({ kind: 'order', picker: 'Chart > + Add Order (catalogue)', label, code: x.code, code_system: /^\d{5}$/.test(x.code) ? 'CPT (labelled LOINC by the screen)' : 'LOINC', name: x.name, category });
  for (const x of cat.panels || []) order(x, `${x.name} · LOINC ${x.code}`, 'laboratory');
  for (const x of cat.labs || []) order(x, `${x.name} · LOINC ${x.code}`, 'laboratory');
  for (const x of cat.imaging || []) order(x, `${x.name} (${x.modality}) · LOINC ${x.code}`, 'imaging');
  for (const x of cat.pathology || []) order(x, `${x.name} (pathology) · LOINC ${x.code}`, 'pathology');
  for (const x of cat.procedures || []) order(x, `${x.name} · LOINC ${x.code}`, x.category);
  return out;
}

const looksCode = (q) => /^[A-Z]\d{2}(\.[0-9A-Z]{0,4})?x*$/i.test(q) || /^\d{4,5}(-\d)?$/.test(q) || /^[A-Z]\d{4}$/i.test(q);

/** Match one query against entries. Codes: exact (dots ignored), else prefix ("I71.2x" or "I71"); words: all must appear. */
export function search(all, q) {
  const query = String(q).trim();
  if (looksCode(query)) {
    const s = bare(query.replace(/\.?x+$/i, ''));
    const exact = all.filter((e) => bare(e.code) === s || new RegExp(`\\b(CPT|HCPCS) ${s}\\b`, 'i').test(e.name));
    if (exact.length) return { match: 'exact code', hits: exact };
    const prefix = all.filter((e) => bare(e.code).startsWith(s) && e.code_system === 'ICD-10-CM');
    if (prefix.length) return { match: 'code prefix', hits: prefix };
    let head = s.slice(0, 3); let near = all.filter((e) => bare(e.code).startsWith(head));
    if (!near.length) { head = s.slice(0, 2); near = all.filter((e) => bare(e.code).startsWith(head)); }
    near = near.slice(0, 5);
    return { match: 'none', hits: [], nearest: near, nearest_basis: `code starts with "${head}"` };
  }
  const ws = words(query).filter((w) => !STOP.has(w));
  const hay = (e) => ` ${words(`${e.label} ${e.category || ''}`).join(' ')} `;
  const has = (e, w) => hay(e).includes(` ${w}`);
  const full = all.filter((e) => ws.length && ws.every((w) => has(e, w)));
  if (full.length) return { match: 'all words', hits: full };
  const scored = all.map((e) => ({ e, n: ws.filter((w) => has(e, w)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 5);
  return { match: 'none', hits: [], nearest: scored.map((x) => x.e), nearest_basis: `shares ${scored[0]?.n ?? 0} of ${ws.length} words (${ws.join(', ')})` };
}

export default [{
  name: 'orders.search_catalogue',
  description: 'Look up problems (ICD-10-CM) and orderable tests/imaging/procedures in the platform catalogue that the EHR coded pickers draw from. Returns the EXACT label each picker accepts (Add problem; + Add Order), or states that the item is not in the catalogue (so that picker cannot record it), with the nearest entries and why they are near. Read-only; places nothing.',
  annotations: { readOnlyHint: true },
  friction: ['F71', 'F78'],
  inputSchema: { type: 'object', required: ['queries'], properties: {
    queries: { type: 'array', items: { type: 'string' }, description: 'Codes (ICD-10-CM, CPT, LOINC; "X00.x" = prefix) or words. Each is searched separately.' },
    kind: { type: 'string', enum: ['problem', 'order', 'any'], description: 'Which picker to search. Default "any".' },
  } },
  example: { queries: ['CODE.x', 'CPT-CODE', 'ct chest'], kind: 'any' },
  async run(args, { api }) {
    const kind = args.kind || 'any';
    const cat = await api.get('/api/catalog');
    const all = entries(cat).filter((e) => kind === 'any' || e.kind === kind);
    const results = (args.queries || []).map((q) => {
      const r = search(all, q);
      return {
        query: q, match: r.match,
        in_catalogue: r.hits.length > 0,
        hits: r.hits.map(({ kind: k, picker, label, code, code_system, name, category }) => ({ kind: k, picker, type_exactly: label, code, code_system, name, category: category ?? null })),
        ...(r.hits.length ? {} : {
          not_found: `"${q}" is not among the ${all.length} ${kind === 'any' ? '' : kind + ' '}catalogue entries searched; the coded picker will reject it. Nearest entries are listed for a person to judge; they are NOT equivalents.`,
          nearest: (r.nearest || []).map((e) => ({ type_exactly: e.label, picker: e.picker, code: e.code })), nearest_basis: r.nearest_basis,
        }),
      };
    });
    return {
      defaults: { kind },
      catalogue: { source: 'GET /api/catalog', verified_by_platform: cat.verified ?? null, problems: (cat.problems || []).length, orderables: entries(cat).filter((e) => e.kind === 'order').length },
      results,
      caveats: [
        'Picker labels are rebuilt the way the chart screen builds them; the screen labels every order code "LOINC", including the CPT-coded entries.',
        'An item missing here cannot be recorded through the coded picker. Recording it another way (a note, the free-text code fields of an authorization request) is a person\'s decision.',
        'A "code prefix" hit (e.g. "X00.x") lists all catalogue codes under that prefix; choosing the specific code is clinical.',
      ],
    };
  },
}];
