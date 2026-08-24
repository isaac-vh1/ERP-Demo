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
};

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
const toRow = (item) =>
  Array.isArray(item) ? item : dataHeader.map((_column, index) => item[index]);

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
        .then(([invoiceData, clientData, itemData]) => {
          setInvoices(invoiceData);
          setItems(itemData);
          setClients(clientData);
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
          body: JSON.stringify({ payment_date: updated[IDX.PAYMENT_DATE] }),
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

  const formatDate = (dateStr) => {
    const newDate = new Date(dateStr);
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
            <h3 className="popup-title">{capitalize(page)} Details</h3>
            <div className="popup-body">
            {dataHeader.slice(1).map(([key, type], idx) => (
              <label key={idx} className="popup-field">
                {capitalize(key.replace('_', ' '))}:
                {type === 'date' ? (
                  <DatePicker
                    selected={
                      selectedItem[idx + 1] ? new Date(selectedItem[idx + 1]) : null
                    }
                    onChange={(date) =>
                      setSelectedItem((prev) => ({
                        ...prev,
                        [idx + 1]: date.toUTCString(),
                      }))
                    }
                    dateFormat="yyyy-MM-dd"
                    withPortal
                  />
                ) : (
                  <input
                    type="text"
                    value={selectedItem[idx + 1]}
                    onChange={(e) =>
                      setSelectedItem((prev) => ({
                        ...prev,
                        [idx + 1]: e.target.value,
                      }))
                    }
                  />
                )}
              </label>
            ))}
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
