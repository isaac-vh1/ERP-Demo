// src/pages/InvoicesPage.jsx
import React, { useState, useEffect } from 'react';
import {
  Badge,
  Button,
  Form,
  InputGroup,
  Table,
  Spinner,
} from 'react-bootstrap';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import './Invoices.css';
import { auth } from '../firebase';
import { Helmet } from 'react-helmet';
import HamburgerMenu from '../Components/HamburgerMenu';
import useScrollRestoration from '../Components/useScrollRestoration';
import { DateTime } from 'luxon';
import { useNavigate } from 'react-router-dom';

const IDX = {
  INVOICE_ID: 0,
  CLIENT_ID: 1,
  INVOICE_NUM: 2,
  LOCATION_CODE: 3,
  ISSUE_DATE: 4,
  DUE_DATE: 5,
  PAYMENT_DATE: 6,
  SUBTOTAL: 7,
  SALESTAX: 8,
  BALANCE_DUE: 9,
  TIPS: 10,
  STATUS: 11,
  CREATED_AT: 12,
  UPDATED_AT: 13,
  // Appended by migrations/2026-08-24_invoice_payment_method_and_dor_code.sql.
  // Positions are only the fallback -- the real index comes from the column
  // names the API sends, so a schema change cannot silently shift them.
  PAYMENT_METHOD: 14,
  DOR_LOCATION_CODE: 15,
};

const PAYMENT_METHODS = ['Zelle', 'Card', 'Cash', 'Check', 'Other'];

const page = 'invoice';

const dataHeader = [
  ['invoice_id', 'text'],
  ['client_id', 'text'],
  ['invoice_number', 'text'],
  ['location_code', 'text'],
  ['issue_date', 'date'],
  ['due_date', 'date'],
  ['payment_date', 'date'],
  ['subtotal', 'text'],
  ['salestax', 'text'],
  ['balance_due', 'text'],
  ['tips', 'text'],
  ['status', 'text'],
  ['created_at', 'date'],
  ['updated_at', 'date'],
  ['payment_method', 'text'],
  ['dor_location_code', 'text'],
];

const capitalize = (str) => (str ? str.charAt(0).toUpperCase() + str.slice(1) : '');

// Most recent first uses the invoice's own issue date, falling back to when the
// row was created. updated_at is deliberately ignored so marking an old invoice
// paid does not jump it to the top of the list.
const invoiceRecency = (raw) => {
  const issued = new Date(raw[IDX.ISSUE_DATE]).getTime();
  if (Number.isFinite(issued)) return issued;
  const created = new Date(raw[IDX.CREATED_AT]).getTime();
  return Number.isFinite(created) ? created : 0;
};

const invoiceNumberValue = (raw) =>
  parseFloat(String(raw[IDX.INVOICE_NUM] ?? '').replace(/[^0-9.]/g, '')) || 0;

const money = (value) => parseFloat(value) || 0;

// What the invoice was actually worth. balance_due is not it: that is set to
// zero the moment an invoice is marked paid, so a paid invoice would read
// $0.00. This is the same arithmetic the new-invoice form uses when it creates
// the record, so the column matches the amount that was charged.
const invoiceTotal = (raw) =>
  money(raw[IDX.SUBTOTAL]) + money(raw[IDX.SALESTAX]) + money(raw[IDX.TIPS]);

// Year grouping runs off the same timestamp that drives the sort, so an
// invoice always lands in the year it is listed under.
const invoiceYear = (raw) => {
  const stamp = invoiceRecency(raw);
  return stamp ? String(new Date(stamp).getFullYear()) : '';
};

const CURRENT_YEAR = String(new Date().getFullYear());
const ALL_YEARS = 'all';

// Rows arrive from the API as arrays, but the edit popup builds an object
// keyed by column index. Convert back before storing, or the list ends up
// holding a mix of arrays and objects and every later read has to cope with
// both — which is why an edited row behaved differently from a fresh one.
const toRow = (item) => {
  if (Array.isArray(item)) return item;
  const highestIndex = Object.keys(item).reduce(
    (max, key) => (Number.isInteger(Number(key)) ? Math.max(max, Number(key)) : max),
    dataHeader.length - 1
  );
  return Array.from({ length: highestIndex + 1 }, (_value, index) => item[index]);
};

const byUnpaidThenNewest = (a, b) => {
  // Unpaid invoices stay pinned to the top
  const aUnpaid = a.raw[IDX.STATUS] !== 'paid';
  const bUnpaid = b.raw[IDX.STATUS] !== 'paid';
  if (aUnpaid !== bUnpaid) return aUnpaid ? -1 : 1;
  // Then newest first, with the invoice number breaking same-day ties
  const recencyDelta = invoiceRecency(b.raw) - invoiceRecency(a.raw);
  if (recencyDelta !== 0) return recencyDelta;
  return invoiceNumberValue(b.raw) - invoiceNumberValue(a.raw);
};

const InvoicesPage = ({ toggleSidebar, collapsed }) => {
  const [invoices, setInvoices] = useState([]);
  const [items, setItems] = useState([]);
  const [clients, setClients] = useState([]);
  const [columns, setColumns] = useState([]);
  const [savingMethodId, setSavingMethodId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [yearFilter, setYearFilter] = useState(CURRENT_YEAR);
  const [selectedItem, setSelectedItem] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const user = auth.currentUser;
  const navigate = useNavigate()
  // Puts the list back where it was when returning from an invoice.
  const scrollAnchor = useScrollRestoration(!loading);

  useEffect(() => {
    if (!user) return;
    user.getIdToken().then((token) => {
      fetch('/api/manager/invoicesData', {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => r.json())
        .then(([invoiceData, clientData, itemData, columnNames]) => {
          setInvoices(invoiceData);
          setItems(itemData);
          setClients(clientData);
          setColumns(Array.isArray(columnNames) ? columnNames : []);
        })
        .catch((e) => {
          console.error(e);
          setError(`Could not load invoices. ${e.message || e}`);
        })
        .finally(() => setLoading(false));
    });
  }, [user]);

  /* ─────── Derived helpers ─────── */
  const enriched = invoices.map((inv) => {
    const clientRow = clients.find(
      (c) => String(c[0]) === String(inv[IDX.CLIENT_ID])
    );
    const clientName = clientRow
      ? `${clientRow[1] || ''} ${clientRow[2] || ''}`.trim()
      : '(no match)';
    const invItems = items.filter((i) => i[1] === inv[IDX.INVOICE_ID]);
    const totalItem = invItems.reduce((s, i) => s + parseFloat(i[3]), 0);
    return { raw: inv, clientName: clientName, items: invItems, totalItem };
  });

  // Locate the migrated columns by name; fall back to their documented
  // positions when the API did not send names.
  const columnIndex = (name, fallback) => {
    const found = columns.indexOf(name);
    return found >= 0 ? found : fallback;
  };
  const paymentMethodIdx = columnIndex('payment_method', IDX.PAYMENT_METHOD);
  const dorCodeIdx = columnIndex('dor_location_code', IDX.DOR_LOCATION_CODE);
  // With no column list we assume the migration is applied rather than hiding
  // a working feature.
  const hasPaymentMethod = !columns.length || columns.includes('payment_method');

  const term = searchTerm.trim().toLowerCase();
  const searched = enriched.filter(({ raw, clientName }) => {
    const invoiceNum = String(raw[IDX.INVOICE_NUM] ?? '').toLowerCase();
    return invoiceNum.includes(term) || clientName.toLowerCase().includes(term);
  });

  const filtered = searched
    .filter(({ raw }) => yearFilter === ALL_YEARS || invoiceYear(raw) === yearFilter)
    .sort(byUnpaidThenNewest);

  // The current year is always offered even before the first invoice of the
  // year exists, so the default selection is never an empty dropdown.
  const availableYears = Array.from(
    new Set([CURRENT_YEAR, ...invoices.map(invoiceYear).filter(Boolean)])
  ).sort((a, b) => Number(b) - Number(a));

  const hiddenByYear = yearFilter === ALL_YEARS ? 0 : searched.length - filtered.length;
  const hiddenUnpaid =
    yearFilter === ALL_YEARS
      ? 0
      : searched.filter(
          ({ raw }) => invoiceYear(raw) !== yearFilter && raw[IDX.STATUS] !== 'paid'
        ).length;

  const totalOutstanding = enriched.reduce((s, { raw }) => s + parseFloat(raw[IDX.BALANCE_DUE] || 0), 0);
  const isOverdue = (raw) => raw[IDX.STATUS] === 'pending' && new Date(raw[IDX.DUE_DATE]) < new Date();

  /* ─────── CRUD helpers ─────── */
  const handleExportCSV = () => {
    const header = ['Invoice #', 'Client', 'Issue', 'Due', 'Total', 'Status'];
    const rows = enriched.map(({ raw, clientName }) => [
      raw[IDX.INVOICE_NUM],
      clientName,
      raw[IDX.ISSUE_DATE],
      raw[IDX.DUE_DATE],
      invoiceTotal(raw).toFixed(2),
      raw[IDX.STATUS],
    ]);
    const csv = [header, ...rows].map((r) => r.join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: url, download: 'invoices.csv' }).click();
    URL.revokeObjectURL(url);
  };

  const handleView = (inv) => navigate(`/invoice#${inv[IDX.INVOICE_ID]}`);
  const handleRowClick = (inv) => setSelectedItem({...inv});

  const handlePaid = (inv) => {
    const today = DateTime.local();
    const updated = {
      ...inv,
      [IDX.STATUS]: 'paid',
      [IDX.BALANCE_DUE]: 0,
      [IDX.PAYMENT_DATE]: today.toUTC().toISO(),
    };
    if (!user) return;
    setError('');
    user.getIdToken().then(async (token) => {
      try {
        const res = await fetch(`/api/manager/invoice/${inv[IDX.INVOICE_ID]}/mark-paid`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
          payment_date: updated[IDX.PAYMENT_DATE],
          payment_method: inv[paymentMethodIdx] || '',
        }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Mark paid failed (${res.status}).`);
        }
        setInvoices((cur) => cur.map((row) => (row[IDX.INVOICE_ID] === inv[IDX.INVOICE_ID] ? toRow(updated) : row)));
        if (selectedItem && selectedItem[IDX.INVOICE_ID] === inv[IDX.INVOICE_ID]) {
          closePopup();
        }
      } catch (e) {
        console.error(e);
        setError(`Could not mark the invoice paid. ${e.message || e}`);
      }
    });
  };

  // Recording how a payment came in is its own small write, so changing it
  // from the list does not drag the whole invoice row through an update.
  const handlePaymentMethod = (inv, method) => {
    if (!user) return;
    const invoiceId = inv[IDX.INVOICE_ID];
    setError('');
    setSavingMethodId(invoiceId);
    user.getIdToken().then(async (token) => {
      try {
        const res = await fetch(`/api/manager/invoice/${invoiceId}/payment-method`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ payment_method: method }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Update failed (${res.status}).`);
        }
        setInvoices((cur) =>
          cur.map((row) => {
            if (row[IDX.INVOICE_ID] !== invoiceId) return row;
            const next = toRow(row).slice();
            next[paymentMethodIdx] = method;
            return next;
          })
        );
      } catch (e) {
        console.error(e);
        setError(`Could not save the payment method. ${e.message || e}`);
      } finally {
        setSavingMethodId(null);
      }
    });
  };

  const handleDelete = (invoiceId) => {
    if (!user) return;
    setError('');
    user.getIdToken().then(async (token) => {
      try {
        const res = await fetch('/api/manager/delete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(['invoices', invoiceId]),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Delete failed (${res.status}).`);
        }
        setInvoices((cur) => cur.filter((row) => row[IDX.INVOICE_ID] !== invoiceId));
        if (selectedItem && selectedItem[IDX.INVOICE_ID] === invoiceId) {
          closePopup();
        }
      } catch (e) {
        console.error(e);
        setError(`Could not delete the invoice. ${e.message || e}`);
      }
    });
  };

  const saveChanges = (selectedItem) => {
    if (!user || saving) return;
    setError('');
    setSaving(true);
    user.getIdToken().then(async (token) => {
      try {
        const res = await fetch('/api/manager/update/invoices', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({selectedItem}),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.error || `Update failed (${res.status}).`);
        }
        setInvoices((cur) => cur.map((row) => (row[IDX.INVOICE_ID] === selectedItem[IDX.INVOICE_ID] ? toRow(selectedItem) : row)));
        closePopup();
      } catch (e) {
        console.error(e);
        setError(`Could not save the invoice. ${e.message || e}`);
      } finally {
        setSaving(false);
      }
    });
  };

  const closePopup = () => setSelectedItem(null);

  /* ─────── Details dialog ─────── */
  const selectedInvoiceId = selectedItem ? selectedItem[IDX.INVOICE_ID] : null;
  const selectedItems =
    selectedInvoiceId === null ? [] : items.filter((item) => item[1] === selectedInvoiceId);
  const selectedClientName = selectedItem
    ? enriched.find(({ raw }) => raw[IDX.INVOICE_ID] === selectedInvoiceId)?.clientName || ''
    : '';

  const setField = (index, value) => setSelectedItem((prev) => ({ ...prev, [index]: value }));

  const textField = (label, index) => (
    <label className="popup-field" key={label}>
      <span className="popup-label">{label}</span>
      <input
        className="popup-input"
        type="text"
        value={selectedItem[index] ?? ''}
        onChange={(e) => setField(index, e.target.value)}
      />
    </label>
  );

  const dateField = (label, index) => (
    <label className="popup-field" key={label}>
      <span className="popup-label">{label}</span>
      <DatePicker
        selected={selectedItem[index] ? new Date(selectedItem[index]) : null}
        onChange={(date) => setField(index, date.toUTCString())}
        dateFormat="yyyy-MM-dd"
        className="popup-input"
        withPortal
      />
    </label>
  );

  const formatDate = (dateStr) => {
    if (!dateStr) return '—';
    const newDate = new Date(dateStr);
    if (Number.isNaN(newDate.getTime())) return String(dateStr);
    return newDate.getMonth() + 1 + '/' + newDate.getDate() + '/' + newDate.getFullYear();
  };

  if (loading) return <Spinner className="m-5" />;

  return (
    <div className="container py-4" ref={scrollAnchor}>
      <Helmet>
        <title>{capitalize(page)}</title>
      </Helmet>
      <header className="d-flex justify-content-between align-items-center mb-3">
        <div className="menu-toggle" onClick={toggleSidebar}>
          <HamburgerMenu collapsed={collapsed} />
        </div>
        <h1>Invoice Manager</h1>
        <Button onClick={() => navigate('/new-invoice')}>New Invoice</Button>
      <Button size="sm" onClick={handleExportCSV} variant="outline-secondary">
        Export CSV
      </Button>
      <Button size="sm" className="ms-2" onClick={() => window.print()} variant="outline-secondary">
        Print
      </Button>
      </header>
      <div className="summary mb-2">
        <strong>Total Outstanding:</strong> ${totalOutstanding.toFixed(2)}{' '}
        <span className="text-muted">(all years)</span>
      </div>

      <InputGroup className="mb-3">
        <Form.Control
          placeholder="Search by invoice # or client"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
        />
        <Form.Select
          aria-label="Filter invoices by year"
          value={yearFilter}
          onChange={(e) => setYearFilter(e.target.value)}
          style={{ maxWidth: 160 }}
        >
          {availableYears.map((year) => (
            <option key={year} value={year}>{year}</option>
          ))}
          <option value={ALL_YEARS}>All years</option>
        </Form.Select>
      </InputGroup>

      {hiddenByYear > 0 && (
        <div className="invoices-year-hint mb-3">
          {hiddenUnpaid > 0
            ? `${hiddenUnpaid} unpaid invoice${hiddenUnpaid === 1 ? '' : 's'} from other years ${hiddenUnpaid === 1 ? 'is' : 'are'} hidden by this filter.`
            : `${hiddenByYear} invoice${hiddenByYear === 1 ? '' : 's'} from other years ${hiddenByYear === 1 ? 'is' : 'are'} hidden.`}
          <Button variant="link" size="sm" className="p-0 ms-2 align-baseline" onClick={() => setYearFilter(ALL_YEARS)}>
            Show all years
          </Button>
        </div>
      )}

      {error && (
        <div className="alert alert-danger d-flex justify-content-between align-items-start gap-3">
          <span>{error}</span>
          <Button variant="link" size="sm" className="p-0 align-baseline" onClick={() => setError('')}>
            Dismiss
          </Button>
        </div>
      )}

      <Table striped hover responsive>
        <thead>
          <tr>
            <th>#</th>
            <th>Client</th>
            <th>Issue</th>
            <th>Due</th>
            <th>Total</th>
            <th>Status</th>
            <th>Paid via</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(({ raw, clientName }) => (
            <tr key={raw[IDX.INVOICE_ID]}>
              <td>{raw[IDX.INVOICE_NUM]}</td>
              <td>{clientName}</td>
              <td>{formatDate(raw[IDX.ISSUE_DATE])}</td>
              <td>{formatDate(raw[IDX.DUE_DATE])}</td>
              <td>${invoiceTotal(raw).toFixed(2)}</td>
              <td>
                <Badge bg={raw[IDX.STATUS] === 'paid' ? 'success' : isOverdue(raw) ? 'danger' : 'primary'}>
                  {isOverdue(raw) ? 'Overdue' : capitalize(raw[IDX.STATUS])}
                </Badge>
              </td>
              <td onClick={(event) => event.stopPropagation()}>
                <Form.Select
                  size="sm"
                  aria-label={`Payment method for invoice ${raw[IDX.INVOICE_NUM]}`}
                  value={raw[paymentMethodIdx] || ''}
                  disabled={!hasPaymentMethod || savingMethodId === raw[IDX.INVOICE_ID]}
                  title={hasPaymentMethod ? undefined : 'Run the invoice payment_method migration to enable this.'}
                  onChange={(event) => handlePaymentMethod(raw, event.target.value)}
                  style={{ minWidth: 110 }}
                >
                  <option value="">—</option>
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>{method}</option>
                  ))}
                </Form.Select>
              </td>
              <td>
                {raw[IDX.STATUS] !== 'paid' && (
                  <Button size="sm" className="me-1" variant="outline-success" onClick={() => handlePaid(raw)}>
                    Paid
                  </Button>
                )}
                <Button size="sm" className="me-1" variant="outline-primary" onClick={() => handleView(raw)}>
                  View
                </Button>
                <Button size="sm" className="me-1" variant="outline-warning" onClick={() => handleRowClick(raw)}>
                  Edit
                </Button>
                <Button size="sm" variant="outline-danger" onClick={() => handleDelete(raw[IDX.INVOICE_ID])}>
                  Delete
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {selectedItem && (
        <div className="table-popup invoices-popup" onClick={closePopup}>
          <div className="popup-content" onClick={(e) => e.stopPropagation()}>
            <div className="popup-head">
              <div>
                <h3 className="popup-title">Invoice {selectedItem[IDX.INVOICE_NUM] || ''}</h3>
                <div className="popup-subtitle">{selectedClientName}</div>
              </div>
              <Badge bg={selectedItem[IDX.STATUS] === 'paid' ? 'success' : 'primary'}>
                {capitalize(selectedItem[IDX.STATUS])}
              </Badge>
            </div>

            <div className="popup-body">
              <div className="popup-summary">
                <div>
                  <span>Total</span>
                  <strong>${invoiceTotal(selectedItem).toFixed(2)}</strong>
                </div>
                <div>
                  <span>Issued</span>
                  <strong>{formatDate(selectedItem[IDX.ISSUE_DATE])}</strong>
                </div>
                <div>
                  <span>Due</span>
                  <strong>{formatDate(selectedItem[IDX.DUE_DATE])}</strong>
                </div>
                <div>
                  <span>Paid</span>
                  <strong>{selectedItem[IDX.PAYMENT_DATE] ? formatDate(selectedItem[IDX.PAYMENT_DATE]) : '—'}</strong>
                </div>
              </div>

              <h4 className="popup-section-title">Line Items</h4>
              {selectedItems.length ? (
                <table className="popup-items">
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th className="text-end">Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedItems.map((item) => (
                      <tr key={item[0]}>
                        <td>{item[2] || 'No description'}</td>
                        <td className="text-end">${(parseFloat(item[3]) || 0).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{selectedItems.length} item{selectedItems.length === 1 ? '' : 's'}</td>
                      <td className="text-end">
                        ${selectedItems.reduce((sum, item) => sum + (parseFloat(item[3]) || 0), 0).toFixed(2)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <p className="popup-empty">No line items recorded for this invoice.</p>
              )}

              <h4 className="popup-section-title">Invoice</h4>
              <div className="popup-grid">
                {textField('Invoice number', IDX.INVOICE_NUM)}
                {textField('Status', IDX.STATUS)}
                {dateField('Issue date', IDX.ISSUE_DATE)}
                {dateField('Due date', IDX.DUE_DATE)}
                {textField('Location', IDX.LOCATION_CODE)}
                {textField('DOR location code', dorCodeIdx)}
              </div>

              <h4 className="popup-section-title">Payment</h4>
              <div className="popup-grid">
                <label className="popup-field">
                  <span className="popup-label">Received via</span>
                  <select
                    className="popup-input"
                    value={selectedItem[paymentMethodIdx] || ''}
                    onChange={(e) =>
                      setSelectedItem((prev) => ({ ...prev, [paymentMethodIdx]: e.target.value }))
                    }
                  >
                    <option value="">Not recorded</option>
                    {PAYMENT_METHODS.map((method) => (
                      <option key={method} value={method}>{method}</option>
                    ))}
                  </select>
                </label>
                {dateField('Payment date', IDX.PAYMENT_DATE)}
              </div>

              <h4 className="popup-section-title">Amounts</h4>
              <div className="popup-grid">
                {textField('Subtotal', IDX.SUBTOTAL)}
                {textField('Sales tax', IDX.SALESTAX)}
                {textField('Tips', IDX.TIPS)}
                {textField('Balance due', IDX.BALANCE_DUE)}
              </div>

              <div className="popup-meta">
                Created {formatDate(selectedItem[IDX.CREATED_AT])} · Last updated{' '}
                {formatDate(selectedItem[IDX.UPDATED_AT])}
              </div>
            </div>

            <div className="popup-buttons">
              <Button variant="secondary" className="me-2" onClick={closePopup}>
                Cancel
              </Button>
              <Button variant="primary" disabled={saving} onClick={() => saveChanges(selectedItem)}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
              <Button variant="danger" className="ms-2" onClick={() => handleDelete(selectedItem[IDX.INVOICE_ID])}>
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default InvoicesPage;
