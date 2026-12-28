// The customers, suppliers or members of each demo company, as three of its systems hold them. Invented, like the companies. Only data.
// The same party is written differently from system to system, so that matching has something to do: some rows share an email or a phone, some only a name and a postcode,
// a few are close enough that a person has to say, two rows cannot be read, one row is sent twice and one party is restricted.
type Company = { /** People are written "LAST, FIRST" by the second and third system. */ people?: true; domain: string; area: string; zip: number; sources: [code: string, prefix: string][]; names: string[]; /** How another system writes a name, where it is not plainly the same. */ alts: Record<number, string> };
export const PARTY_DATA: Record<string, Company> = {
  insurer: { people: true, domain: 'mailbox.example', area: '207', zip: 4101, sources: [['policy-admin', 'PH'], ['claims', 'CL'], ['billing', 'BA']],
    names: ['Marguerite Odell', 'Desmond Achterberg', 'Priscilla Vandermeer', 'Theodore Lindqvist', 'Rosalind Whitcombe', 'Ignatius Bellweather', 'Henrietta Stavros', 'Cornelius Abernathy', 'Wilhelmina Castellanos', 'Bartholomew Nakagawa',
      'Leopold Fitzgerald', 'Seraphina Okonkwo', 'Augustin Delacroix', 'Clementine Hargrove', 'Thaddeus Montoya', 'Philippa Rasmussen'],
    alts: { 7: 'Abernathy, Cornelius J. Jr.', 8: 'Wilhelmina Castellanos-Ruiz', 9: 'Bartholomew Nakagava', 12: 'Augustine Delacroix' } },
  health: { domain: 'clinic.example', area: '563', zip: 52001, sources: [['referrals', 'RF'], ['auth-queue', 'AQ'], ['billing', 'PB']],
    names: ['Pine Ridge Family Medicine', 'Lakeshore Orthopedic Associates', 'Willow Creek Pediatrics', 'Summit Cardiology Group', 'Riverbend Imaging Center', 'Harvest Moon Behavioral Health', 'Stonebridge Physical Therapy', 'Maple Hollow Internal Medicine',
      'Northfield Surgical Partners', 'Cedar Bluff Womens Health', 'Prairie View Dermatology', 'Elk Meadow Urgent Care', 'Birchwood Neurology Clinic', 'Foxglove Endocrinology', 'Granite Falls Oncology', 'Tamarack Sleep Center'],
    alts: { 7: 'Maple Hollow Int. Medicine', 8: 'Northfield Surgery Partners', 9: 'Cedar Bluff Health for Women', 12: 'Birchwood Neuro Clinic' } },
  cpg: { domain: 'retail.example', area: '312', zip: 60601, sources: [['invoicing', 'AR'], ['deductions', 'DW'], ['orders', 'OS']],
    names: ['Fairway Markets Inc.', 'Northgate Grocers Ltd.', 'Sunrise Food Stores', 'Harbor Street Co-op', 'Greenleaf Natural Foods LLC', 'Kingsbridge Wholesale Club', 'Pioneer Valley Supermarkets', 'Bluebird Convenience Stores',
      'Meadowlark Farm Markets', 'Copperfield Discount Foods', 'Lantern Hill Grocery', 'Silver Birch Markets Inc.', 'Redwood Pantry Stores', 'Tidewater Provisions Co.', 'Oak & Ivy Fine Foods', 'Marlowe Brothers Distributing'],
    alts: { 7: 'Bluebird Conv. Stores', 8: 'Meadowlark Markets', 9: 'Copperfield Foods', 12: 'Redwood Pantry' } },
  manufacturing: { domain: 'supplier.example', area: '216', zip: 44101, sources: [['erp', 'V'], ['quality', 'QS'], ['purchasing', 'PO']],
    names: ['Altmann Feinmechanik GmbH', 'Brighton Alloys Ltd', 'Castillo Tooling S.A.', 'Dunmore Heat Treating Inc.', 'Eastlake Fasteners LLC', 'Falkenrath Aerospace Coatings GmbH', 'Glenhaven Castings Ltd', 'Hoshino Precision Bearings',
      'Ironbridge Metrology Services', 'Jorgensen Surface Finishing', 'Kowalczyk Gauge Works', 'Lindholm Carbide AB', 'Montclair Polymer Seals', 'Novak Anodizing s.r.o.', 'Oberlin Machine Tools Inc.', 'Pemberton Wire & Cable'],
    alts: { 7: 'Hoshino Bearings', 8: 'Ironbridge Metrology', 9: 'Jorgensen Finishing', 12: 'Montclair Seals & Polymers' } },
};
/** The party that the first system calls restricted. The other systems do not, and its record stays restricted all the same. */
const RESTRICTED = 5;
type Kind = 'full' | 'email' | 'phone' | 'name' | 'near';
/** Which parties each system holds, and what it knows of them. The first is the system of record. */
const PLAN: [number, Kind][][] = [
  Array.from({ length: 13 }, (_, i) => [i, 'full'] as [number, Kind]),
  [[0, 'email'], [1, 'email'], [5, 'email'], [9, 'email'], [2, 'phone'], [3, 'phone'], [4, 'name'], [6, 'name'], [7, 'near'], [8, 'near'], [13, 'full'], [14, 'full']],
  [[0, 'phone'], [2, 'email'], [4, 'email'], [6, 'email'], [13, 'email'], [10, 'phone'], [11, 'name'], [14, 'name'], [1, 'name'], [9, 'near'], [12, 'near'], [15, 'full']],
];
const cell = (s: string) => /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s, slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** The three files of one company, each as its system writes it. The third puts its columns in another order. */
export function partyFilesOf(organization: string): { source: string; fileName: string; csv: string }[] {
  const d = PARTY_DATA[organization]!, words = (i: number) => d.names[i]!.split(' ');
  const email = (i: number) => d.people ? `${words(i).join('.').toLowerCase()}@${d.domain}` : `accounts@${slug(words(i).slice(0, 2).join(''))}.example`;
  const local = (i: number) => `555-01${String(10 + i * 5).padStart(2, '0')}`, postcode = (i: number) => String(d.zip + i * 3).padStart(5, '0');
  /** The same name as another system would type it. */
  const loud = (i: number) => d.people ? `${words(i).at(-1)}, ${words(i).slice(0, -1).join(' ')}`.toUpperCase() : d.names[i]!.toUpperCase().replace(/[.,]/g, '');
  return d.sources.map(([source, prefix], n) => {
    const columns = n === 2 ? ['name', 'external_id', 'postcode', 'phone', 'email', 'classification'] : ['external_id', 'name', 'email', 'phone', 'postcode', 'classification'];
    const line = (v: Record<string, string>) => columns.map(c => cell(v[c] ?? '')).join(','), id = (i: number) => `${prefix}-${1001 + i * 7 + n}`;
    const rows = PLAN[n]!.map(([i, kind]) => line({ external_id: id(i), classification: n === 0 && i === RESTRICTED ? 'restricted' : 'internal', postcode: kind === 'email' || kind === 'phone' ? '' : postcode(i),
      name: kind === 'full' ? d.names[i]! : kind === 'near' ? d.alts[i]! : loud(i),
      email: kind === 'full' ? email(i) : kind === 'email' ? ` ${email(i).replace(/^./, x => x.toUpperCase())}` : '',
      phone: kind === 'full' ? `(${d.area}) ${local(i)}` : kind === 'phone' ? `+1 ${d.area}.${local(i).replace('-', '.')}` : '' }));
    // What cannot be read, and what was sent twice.
    if (n === 0) rows.push(line({ external_id: id(40), name: d.people ? 'Estate of a former policyholder' : 'Account closed in migration', email: 'no address on file', postcode: postcode(1), classification: 'internal' }));
    if (n === 1) rows.push(rows[0]!, line({ external_id: id(41), name: '', phone: `(${d.area}) 555-0199`, classification: 'internal' }));
    return { source, fileName: `${source}-parties.csv`, csv: [columns.join(','), ...rows].join('\n') + '\n' };
  });
}
