// What each company of the demo hands in: one export of work to sort, and its procedures. Invented, like the companies. Only data, so a page may read it too.
import { MARKET_OPERATING } from './markets.ts';
type Doc = { title: string; restricted?: true; passages: string[] };
export type MarketData = { prefix: string; /** Internal work, oldest first. */ work: string[]; /** Work whose text no model may read. */ restricted: string[]; documents: Doc[] };
export const MARKET_DATA: Record<string, MarketData> = {
  insurer: { prefix: 'HM', work: [
    'Rear-end collision on Route 9, other driver insured elsewhere, photos attached', 'Hail damage to roof and gutters after the storm of 14 December', 'Water in the basement from a failed sump pump, contractor estimate enclosed',
    'Windshield cracked by road debris, policyholder asks for the glass program', 'Theft of tools from a locked work van, police report number given', 'Tree fell on a detached garage, no injuries, adjuster visit requested',
    'Slip on an icy store entrance, claimant asks who pays the clinic bill', 'Kitchen fire, cabinets and range lost, family is staying in a hotel', 'Parked car hit overnight, no note left, neighbor has camera footage',
    'Burst pipe on the second floor, ceiling below has come down', 'Two estimates for the same bumper repair differ by more than double', 'Rental car asked for while the vehicle is in the shop, coverage unclear',
    'Dog bite reported by a delivery driver at the insured address', 'Wind lifted shingles on a commercial roof, tenant reports leaks', 'Total loss valuation disputed, owner sends three comparable listings',
    'Stolen catalytic converter, second time this year at the same address', 'Fender damage in a parking lot, both drivers say the other reversed', 'Lightning strike took out the well pump and two appliances',
    'Policyholder asks why the deductible was applied twice on one storm', 'Body shop supplement received for hidden frame damage' ],
    restricted: ['Claim file with surgery notes and a disability rating from the treating doctor', 'Referral: the same repair invoice appears on four unrelated claims', "Letter from an attorney with a minor claimant's medical records"],
    documents: [
      { title: 'First notice of loss', passages: ['Every first notice is acknowledged to the policyholder within 1 business day.', 'A claim with an injury is assigned to the Injury desk, whatever else was damaged.', 'A claim without a policy number is returned with a question and not assigned.'] },
      { title: 'Property claims after a storm', passages: ['Wind and hail claims from one storm share one deductible for each policy.', 'An adjuster visits within 5 business days when the roof estimate is above $7,500.', 'Emergency repairs to stop further damage are paid without prior approval up to $2,500.'] },
      { title: 'Auto repair and rental', passages: ['A rental car is covered for at most 30 days while a covered repair is done.', 'Glass-only damage goes to the glass program and has no deductible.', 'When two estimates differ by more than 25 percent, an appraiser inspects the vehicle.'] },
      { title: 'Referral to special investigations', restricted: true, passages: ['A claim is referred when the same invoice, shop or phone number appears on three or more unrelated claims.', 'The policyholder is not told of a referral.', 'Payment is held for at most 30 days while a referral is open.'] } ] },
  health: { prefix: 'CV', work: [
    'MRI of the lumbar spine requested after six weeks of physical therapy', 'Knee arthroscopy scheduled for next Tuesday, authorization not yet on file', 'Brand-name inhaler requested, pharmacy says the generic is on the list',
    'CT of the chest with contrast, ordering office sent the wrong procedure code', 'Sleep study at home requested, plan asks for a questionnaire first', 'Cataract surgery, second eye, first eye was approved in October',
    'Infusion therapy renewal, the current approval ends on the last day of the month', 'Request for 12 more physical therapy visits after a shoulder repair', 'Echocardiogram ordered before chemotherapy starts next week',
    'Continuous glucose monitor refill denied at the pharmacy counter', 'Outpatient hernia repair, surgeon is out of network, patient asks for an exception', 'PET scan requested for staging, oncology marks it urgent',
    'Durable medical equipment: a walker and a shower chair after hip replacement', 'Specialty drug needs a step-therapy record that the office says it already sent', 'Peer-to-peer call asked for after a denial of a spinal injection',
    'Duplicate request: the same MRI was submitted by two offices', 'Authorization approved for the wrong facility, surgery is at the main campus', 'Home health visits after discharge, 3 a week for 4 weeks',
    'Genetic test ordered before a medication change', 'Request missing the clinical notes that the checklist asks for' ],
    restricted: ['Inpatient stay request with psychotherapy notes attached', 'Substance use treatment program, records sent under a signed release', 'Request for a minor with a custody order naming who may be told'],
    documents: [
      { title: 'Turnaround for prior authorizations', passages: ['A standard request is decided within 7 calendar days of receiving it complete.', 'An urgent request is decided within 72 hours.', 'A request without clinical notes is returned with a question and the clock stops until they arrive.'] },
      { title: 'Imaging requests', passages: ['An MRI of the spine needs 6 weeks of conservative treatment on record, unless there is a red-flag finding.', 'A wrong procedure code is corrected by the ordering office and not by the plan.', 'An approval for imaging is valid for 60 days.'] },
      { title: 'Surgery and facility', passages: ['An approval names one facility, and a change of facility needs a new request.', "A second-side procedure within 90 days uses the first approval's clinical record.", 'An out-of-network surgeon needs an exception signed by a medical director.'] },
      { title: 'Behavioral health records', restricted: true, passages: ['Psychotherapy notes are read only by the behavioral health team.', "Substance use treatment records are shared only under the patient's signed release.", 'These requests are never sorted by a model.'] } ] },
  cpg: { prefix: 'BW', work: [
    'Deduction for a promotion that ended two weeks before the ship date', 'Short shipment claimed: 40 cases missing on a signed delivery receipt', 'Price difference on 6 items after the January list change',
    'Compliance fine for a late delivery to the distribution center', 'Unsaleables allowance taken twice in the same quarter', 'Deduction with no backup, only a reference number on the remittance',
    'Freight charge-back for a pallet that was the wrong height', 'Scan-down promotion billed at a higher rate than the deal sheet', 'Retailer says the label barcode would not scan at receiving',
    'New item slotting fee deducted, sales says it was waived', 'Damaged goods claim with photos, carrier already paid part', 'Coupon redemption above the forecast by 60 percent in one region',
    'Early-pay discount taken on an invoice paid 20 days late', 'Deduction for a display that the stores say never arrived', 'Duplicate deduction: the same claim number on two remittances',
    'Fine for an advance ship notice sent after the truck arrived', 'Promotion funds claimed by a banner that was not in the deal', 'Price protection requested on inventory bought before a decrease',
    'Shortage claim on a full truckload sealed at our dock', 'Returned seasonal product deducted at full price, agreement says 50 percent' ],
    restricted: ["Deduction dispute quoting the confidential terms of another retailer's contract", "Audit letter from a retailer's recovery firm naming an employee", 'Legal hold: correspondence about a disputed annual rebate'],
    documents: [
      { title: 'Trade promotion deductions', passages: ['A promotion deduction is valid only for shipments inside the dates on the signed deal sheet.', 'A rate above the deal sheet is disputed for the difference, not for the whole claim.', 'A banner that is not named on the deal sheet has no claim to its funds.'] },
      { title: 'Shortages and damage', passages: ['A shortage claim needs the signed delivery receipt with the exception noted on it.', 'A sealed full truckload is disputed when the seal number matches at receiving.', 'A shortage claim sent more than 60 days after delivery is disputed.'] },
      { title: 'Pricing and compliance fines', passages: ['The price on the order date applies, not the price on the ship date.', 'A late-delivery fine is disputed when the carrier was chosen by the retailer.', 'A deduction without backup is returned with a question within 5 business days.'] },
      { title: 'Customer contract terms', restricted: true, passages: ['Contract terms of one retailer are never quoted in a dispute with another.', 'Annual rebate terms are read only by the account lead and finance.', "A recovery firm's audit is answered by finance, not by the account team."] } ] },
  manufacturing: { prefix: 'KP', work: [
    'Bore diameter out of tolerance on 12 of 200 housings, lot 4471', 'Supplier bar stock arrived without a material certificate', 'Surface finish too rough on the sealing face after the tool change',
    'Customer returned 30 shafts with thread damage, packaging intact', 'Drawing revision C on the floor, purchase order calls for revision D', 'Coordinate measuring report shows a position error on two holes',
    'Burrs found at final inspection on parts from the second shift', 'Anodize color varies within one batch from the outside processor', 'Hardness below the minimum on heat-treated pins, 3 of 8 samples',
    'First-article inspection failed on a new fixture', 'Gauge found past its calibration date during an audit', 'Castings from a new supplier show porosity after machining',
    'Customer asks for a deviation to accept parts 0.02 mm over', 'Wrong label on a shipped pallet, part number correct, revision wrong', 'Coolant concentration low on machine 7, chatter marks on the parts',
    'Thread gauge does not go on 5 percent of a lot of fittings', 'Supplier corrective action is overdue by 20 days', 'Tolerance on the drawing cannot be measured with the gauges we have',
    'Rework done without a record on traveler 88213', 'Parts mixed between two lots in one bin at packing' ],
    restricted: ['Nonconformance on an export-controlled part, drawing attached', 'Customer complaint naming an operator and a disciplinary action', "Report quoting a customer's proprietary process specification"],
    documents: [
      { title: 'Nonconforming material', passages: ['Nonconforming parts are tagged and moved to the hold area within the shift.', "A deviation needs the customer's written acceptance before any part ships.", 'Rework is recorded on the traveler before the parts return to the line.'] },
      { title: 'Supplier quality', passages: ['Material without a certificate is not released to the floor.', 'A supplier answers a corrective action request within 30 days.', "A new supplier's first three lots are inspected in full."] },
      { title: 'Inspection and gauges', passages: ['A gauge past its calibration date is removed, and the parts it checked since are reviewed.', 'A first article is inspected against every dimension of the current drawing revision.', 'A tolerance that cannot be measured goes to Design engineering with a question.'] },
      { title: 'Controlled drawings', restricted: true, passages: ["Export-controlled drawings are opened only by people on the program's access list.", 'A controlled drawing is never attached to a quality report.', 'These reports are never sorted by a model.'] } ] },
};
const pad = (n: number) => String(n).padStart(4, '0'), cell = (s: string) => /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
/** The export as the company's system writes it, ending the evening before `now`: a restricted row at every eighth place, two rows sent twice, and two that cannot be read. */
export function exportOf(organization: string, now: Date): { fileName: string; csv: string } {
  const d = MARKET_DATA[organization]!, operating = MARKET_OPERATING[organization]!, texts = d.work.slice(0, operating.workCount).map(text => ({ text, label: 'internal' })), lines = ['reference,organization,opened_at,first_assigned_at,reassignments,triage_minutes,classification,summary'];
  d.restricted.forEach((text, i) => texts.splice(7 + i * 8, 0, { text, label: 'restricted' }));
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 6 * 3_600_000, time = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
  const row = (n: number, opened = end - (texts.length - n) * 9_300_000) => [`${d.prefix}-${pad(n + 1)}`, organization, time(opened), time(opened + (operating.assignmentBase + n * 37 % operating.assignmentSpread) * 60_000), n % (operating.reassignmentEvery + 3) === 2 ? 2 : n % operating.reassignmentEvery === 1 ? 1 : 0, operating.triageBase + n * 5 % operating.triageSpread, texts[n]!.label, cell(texts[n]!.text)].join(',');
  texts.forEach((_, n) => lines.push(row(n)));
  lines.push(row(2), row(9), `${d.prefix}-${pad(texts.length + 1)},${organization},yesterday,,0,4,internal,${cell(texts[4]!.text)}`, `${d.prefix}-${pad(texts.length + 2)},${organization},${time(end)},${time(end + 600_000)},0,4,secret,Label of a kind this platform does not know`);
  return { fileName: `${d.prefix.toLowerCase()}-work-export.csv`, csv: lines.join('\n') + '\n' };
}
/** Its procedures, as the Knowledge module takes them. A restricted one is for the reviewer, the admin and the auditor. */
export const documentsOf = (organization: string) => MARKET_DATA[organization]!.documents.map((doc, i) => ({ code: `${MARKET_DATA[organization]!.prefix}-KB-${String(i + 1).padStart(2, '0')}`, organization, title: doc.title,
  classification: doc.restricted ? 'restricted' : 'internal', readers: doc.restricted ? ['admin', 'reviewer', 'auditor'] : ['admin', 'sponsor', 'reviewer', 'operator', 'auditor'], passages: doc.passages }));
