import { useState } from 'react';
import { Field, Input, Select, Textarea } from './ui';

/**
 * Tally-style EXTENDED master details — all OPTIONAL — organized into tabs.
 * Writes into a single nested object: { account, contact, gst, bank, other }.
 * Reused by the Retail Customer and B2B Company forms. Primary mandatory fields
 * (name / company name, email) live in the main form, not here.
 *
 * Props: value (the `tally` object), onChange(nextTally).
 */
const SECTIONS = [
  { key: 'account', label: 'Account' },
  { key: 'contact', label: 'Contact' },
  { key: 'gst', label: 'GST / Tax' },
  { key: 'bank', label: 'Bank' },
  { key: 'other', label: 'Other' },
];

export default function TallyFields({ value = {}, onChange }) {
  const [tab, setTab] = useState('account');
  const grp = (g) => value[g] || {};
  const set = (g, k) => (v) => onChange({ ...value, [g]: { ...grp(g), [k]: v } });
  const T = ({ g, k, label, type = 'text' }) => (
    <Field label={label}>
      <Input type={type} value={grp(g)[k] || ''} onChange={(e) => set(g, k)(e.target.value)} />
    </Field>
  );
  const Chk = ({ g, k, label }) => (
    <label className="flex items-center gap-2 pt-6 text-sm text-ink">
      <input type="checkbox" checked={!!grp(g)[k]} onChange={(e) => set(g, k)(e.target.checked)} /> {label}
    </label>
  );

  return (
    <div className="mt-5 rounded-xl border border-line">
      <div className="flex flex-wrap gap-1 border-b border-line bg-canvas px-2 py-2">
        {SECTIONS.map((s) => (
          <button key={s.key} type="button" onClick={() => setTab(s.key)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === s.key ? 'bg-brand text-white' : 'text-ink-muted hover:bg-surface'}`}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="p-4">
        <p className="mb-3 text-xs text-ink-muted">All fields below are optional.</p>

        {tab === 'account' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <T g="account" k="alias" label="Alias" />
            <T g="account" k="under" label="Group / Under" />
            <T g="account" k="openingBalance" label="Opening Balance" type="number" />
            <Field label="Opening Type">
              <Select value={grp('account').openingType || ''} onChange={(e) => set('account', 'openingType')(e.target.value)}>
                <option value="">—</option><option value="Debit">Debit</option><option value="Credit">Credit</option>
              </Select>
            </Field>
            <T g="account" k="currency" label="Currency" />
            <T g="account" k="exchangeRate" label="Rate of Exchange" type="number" />
            <T g="account" k="creditDays" label="Credit Days" type="number" />
            <T g="account" k="creditLimit" label="Credit Limit" type="number" />
            <T g="account" k="forexAmount" label="Forex Amount" type="number" />
            <T g="account" k="analysisAccount" label="Analysis Account" />
            <T g="account" k="approvalControl" label="Approval Control" />
            <T g="account" k="kycDoneOn" label="KYC Done On" type="date" />
            <Chk g="account" k="maintainBillWise" label="Maintain Balance Bill-Wise" />
            <Chk g="account" k="deactive" label="Deactive?" />
            <Chk g="account" k="blackListed" label="Black Listed?" />
            <div className="sm:col-span-2"><Field label="Notes / Remark"><Textarea value={grp('account').notes || ''} onChange={(e) => set('account', 'notes')(e.target.value)} /></Field></div>
          </div>
        )}

        {tab === 'contact' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <T g="contact" k="mailingName" label="Mailing Name" />
            <div className="sm:col-span-2"><Field label="Address"><Textarea value={grp('contact').address || ''} onChange={(e) => set('contact', 'address')(e.target.value)} /></Field></div>
            <T g="contact" k="city" label="City" />
            <T g="contact" k="state" label="State" />
            <T g="contact" k="country" label="Country" />
            <T g="contact" k="pinCode" label="PIN Code" />
            <T g="contact" k="phone" label="Phone" />
            <T g="contact" k="residencePhone" label="Residence Phone" />
            <T g="contact" k="mobile" label="Mobile" />
            <T g="contact" k="fax" label="Fax" />
            <T g="contact" k="email" label="Email" />
            <T g="contact" k="website" label="Website" />
            <T g="contact" k="location" label="Location" />
            <div className="sm:col-span-2"><Field label="Alternate Address"><Textarea value={grp('contact').altAddress || ''} onChange={(e) => set('contact', 'altAddress')(e.target.value)} /></Field></div>
          </div>
        )}

        {tab === 'gst' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Registration Type">
              <Select value={grp('gst').registrationType || ''} onChange={(e) => set('gst', 'registrationType')(e.target.value)}>
                <option value="">—</option><option>Regular</option><option>Composition</option><option>Unregistered</option><option>Consumer</option>
              </Select>
            </Field>
            <T g="gst" k="gstin" label="GSTIN / UIN" />
            <T g="gst" k="legalName" label="Legal Name" />
            <T g="gst" k="pan" label="PAN" />
            <T g="gst" k="tan" label="TAN" />
            <T g="gst" k="natureOfBody" label="Nature of Body" />
            <Field label="Reverse Charge">
              <Select value={grp('gst').reverseCharge || ''} onChange={(e) => set('gst', 'reverseCharge')(e.target.value)}>
                <option value="">—</option><option>Yes</option><option>No</option>
              </Select>
            </Field>
            <Field label="Composition Scheme">
              <Select value={grp('gst').composition || ''} onChange={(e) => set('gst', 'composition')(e.target.value)}>
                <option value="">—</option><option>Yes</option><option>No</option>
              </Select>
            </Field>
            <Field label="E-commerce Operator">
              <Select value={grp('gst').ecommerce || ''} onChange={(e) => set('gst', 'ecommerce')(e.target.value)}>
                <option value="">—</option><option>Yes</option><option>No</option>
              </Select>
            </Field>
            <T g="gst" k="ecommerceGstin" label="E-commerce GSTIN" />
            <Chk g="gst" k="tdsApplicable" label="TDS Applicable" />
            <T g="gst" k="tdsRate" label="TDS %" type="number" />
            <Chk g="gst" k="tcsApplicable" label="TCS Applicable" />
            <T g="gst" k="tcsRate" label="TCS %" type="number" />
            <Chk g="gst" k="vatApplicable" label="VAT Applicable" />
            <T g="gst" k="vatRate" label="VAT %" type="number" />
            <Field label="Rounding Method">
              <Select value={grp('gst').roundingMethod || ''} onChange={(e) => set('gst', 'roundingMethod')(e.target.value)}>
                <option value="">—</option><option>Normal</option><option>Upward</option><option>Downward</option><option>Not Applicable</option>
              </Select>
            </Field>
          </div>
        )}

        {tab === 'bank' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <T g="bank" k="bankName" label="Bank Name" />
            <T g="bank" k="accountHolder" label="Account Holder" />
            <T g="bank" k="accountNumber" label="Account Number" />
            <T g="bank" k="ifsc" label="IFSC / Bank Code" />
            <T g="bank" k="branch" label="Branch" />
          </div>
        )}

        {tab === 'other' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <T g="other" k="agent" label="Agent / Reference Account" />
            <T g="other" k="creditTerms" label="Credit Terms" />
            <T g="other" k="destination" label="Preferred Destination" />
            <T g="other" k="passportNo" label="Passport No." />
            <T g="other" k="passportExpiry" label="Passport Expiry" type="date" />
            <T g="other" k="airlineCode" label="Airline Code" />
            <T g="other" k="airlineName" label="Airline Name" />
            <T g="other" k="iataCarrier" label="IATA Carrier" />
            <div className="sm:col-span-2"><Field label="Additional Notes"><Textarea value={grp('other').notes || ''} onChange={(e) => set('other', 'notes')(e.target.value)} /></Field></div>
          </div>
        )}
      </div>
    </div>
  );
}
