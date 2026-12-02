'use client';
import React, { useRef, useState } from 'react';
import { Download, FileUp, X } from 'lucide-react';
import { BulkUserResult, BulkUserRow, usersApi } from '../../services/api';
import { downloadText, parseCsv, toCsv } from '../../utils/csv';
import { Button } from '../ui/Button';
import { Card, CardBody } from '../ui/Card';
import { ConfirmModal } from '../common/ConfirmModal';

const MAX_ROWS = 200;
const TEMPLATE = 'name,domainId,email,role,password,company,department,designation\r\nJane Doe,jdoe,jane@example.com,TEAM_LEAD,,,,\r\n';

// Accepted header spellings (lower-cased, spaces/underscores/dashes removed) -> field.
const HEADERS: Record<string, keyof BulkUserRow> = {
  name: 'name', fullname: 'name', domainid: 'domainId', loginid: 'domainId', username: 'domainId', domain: 'domainId',
  email: 'email', emailaddress: 'email', role: 'role', password: 'password',
  company: 'company', department: 'department', designation: 'designation',
};

function toRows(text: string): { rows: BulkUserRow[]; problem?: string } {
  const [head, ...body] = parseCsv(text);
  if (!head) return { rows: [], problem: 'The file is empty.' };
  const cols = head.map(h => HEADERS[h.toLowerCase().replace(/[\s_-]/g, '')]);
  if (!cols.includes('name') || !cols.includes('domainId') || !cols.includes('email')) {
    return { rows: [], problem: 'The first row must be a header with at least: name, domainId, email.' };
  }
  const rows = body.map(r => {
    const o: Record<string, string> = {};
    // a password is taken exactly as typed; every other field is trimmed
    cols.forEach((key, i) => { if (key) o[key] = key === 'password' ? (r[i] ?? '') : (r[i] ?? '').trim(); });
    return o as unknown as BulkUserRow;
  });
  return { rows };
}

export const BulkUserImport: React.FC<{ onClose: () => void; onDone: () => void }> = ({ onClose, onDone }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<BulkUserRow[]>([]);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BulkUserResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  const onFile = async (file?: File) => {
    setResult(null); setProblem(''); setRows([]);
    if (!file) return;
    setFileName(file.name);
    const parsed = toRows(await file.text());
    if (parsed.problem) setProblem(parsed.problem);
    else if (parsed.rows.length === 0) setProblem('No users found in the file.');
    else if (parsed.rows.length > MAX_ROWS) setProblem(`${parsed.rows.length} rows is too many. Import at most ${MAX_ROWS} at a time.`);
    else setRows(parsed.rows);
  };

  const run = async () => {
    setBusy(true); setProblem('');
    try { setResult(await usersApi.bulkCreate(rows)); onDone(); }
    catch (e: any) { setProblem(e?.message || 'Import failed.'); }
    finally { setBusy(false); }
  };

  const withPasswords = result?.created.filter(c => c.tempPassword) ?? [];
  // The temporary passwords exist only in this panel, so closing before they are saved needs a confirmation
  const requestClose = () => (withPasswords.length > 0 && !saved ? setConfirmClose(true) : onClose());

  return (
    <Card className="mb-6 border-indigo-200 bg-indigo-50">
      <CardBody>
        <div className="flex items-start justify-between mb-3">
          <h3 className="font-bold text-indigo-900 flex items-center gap-2"><FileUp size={18} /> Import users from CSV</h3>
          <button type="button" onClick={requestClose} aria-label="Close import" className="text-slate-400 hover:text-slate-700"><X size={18} /></button>
        </div>
        <p className="text-sm text-indigo-900/80 mb-3">
          Columns: <b>name, domainId, email</b> (required), role, password, company, department, designation. Company, department and
          designation match by name or code. Users without a password are e-mailed a link to choose one when SMTP is on;
          otherwise a temporary password is generated for you to hand out. Up to {MAX_ROWS} users per file.
        </p>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="CSV file" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; onFile(f); }} />
          <Button variant="secondary" onClick={() => fileRef.current?.click()} icon={<FileUp size={16} />}>Choose CSV file</Button>
          <Button variant="ghost" onClick={() => downloadText('roomly-users-template.csv', TEMPLATE)} icon={<Download size={16} />}>Download template</Button>
          {fileName && <span className="text-sm text-slate-600">{fileName}{rows.length > 0 && ` · ${rows.length} users`}</span>}
        </div>
        {problem && <p role="alert" className="text-sm text-red-600 mb-3">{problem}</p>}
        {!result && <Button onClick={run} disabled={busy || rows.length === 0}>{busy ? 'Importing…' : `Import ${rows.length || ''} users`}</Button>}
        {result && (
          <div className="space-y-3" aria-live="polite">
            <p className="text-sm font-semibold text-slate-800">
              {result.created.length} created, {result.errors.length} skipped.
              {result.created.some(c => c.inviteSent) && ` ${result.created.filter(c => c.inviteSent).length} invitation e-mails queued.`}
            </p>
            {withPasswords.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <p className="mb-2">Temporary passwords are shown <b>only once</b>. Download them now and hand them out securely.</p>
                <Button variant="secondary" icon={<Download size={16} />}
                  onClick={() => { downloadText('roomly-temporary-passwords.csv', toCsv([['domainId', 'name', 'temporaryPassword'], ...withPasswords.map(c => [c.domainId, c.name, c.tempPassword])])); setSaved(true); }}>
                  Download temporary passwords
                </Button>
              </div>
            )}
            {result.errors.length > 0 && (
              <ul className="text-sm text-red-700 list-disc pl-5">
                {result.errors.map(e => <li key={e.row}>Row {e.row}{e.domainId ? ` (${e.domainId})` : ''}: {e.error}</li>)}
              </ul>
            )}
            <Button variant="ghost" onClick={requestClose}>Close</Button>
          </div>
        )}
      </CardBody>
      <ConfirmModal
        isOpen={confirmClose}
        onClose={() => setConfirmClose(false)}
        onConfirm={() => { setConfirmClose(false); onClose(); }}
        title="Close without saving the passwords?"
        message={`${withPasswords.length} temporary password${withPasswords.length === 1 ? ' is' : 's are'} shown only once and have not been downloaded. After closing you would have to reset each of these accounts by hand.`}
        confirmLabel="Close anyway"
      />
    </Card>
  );
};
