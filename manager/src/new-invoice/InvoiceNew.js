import React, { useEffect, useMemo, useState } from 'react';
import '../InvoicePage/InvoicePage.css';
import './InvoiceNew.css';
import { useNavigate } from 'react-router-dom';
import { auth } from '../firebase';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import { Helmet } from 'react-helmet';
import { DateTime } from 'luxon';
import HamburgerMenu from '../Components/HamburgerMenu';
import { Spinner } from 'react-bootstrap';

const EMPTY_ITEM = ['', '0.00'];

function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function formatCurrency(value) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

const InvoiceNew = ({ collapsed, toggleSidebar }) => {
  // Local midnight, so an evening invoice is not dated tomorrow in UTC.
  const today = DateTime.local().startOf('day');
  const dueDate = today.plus({ days: 30 });
  const [invoiceData, setInvoiceData] = useState([
    '',
    '',
    '',
    '',
    today.toUTC().toHTTP(),
    dueDate.toUTC().toHTTP(),
    '',
    '0.00',
    '0.00',
    '0.00',
    '0.00',
    'pending',
    '0',
  ]);
  const [invoiceItems, setInvoiceItems] = useState([EMPTY_ITEM]);
  const [clientData, setClientData] = useState([]);
  const [locationData, setLocationData] = useState([]);
  const [selectedClientIndex, setSelectedClientIndex] = useState(-1);
  const [selectedLocationIndex, setSelectedLocationIndex] = useState(-1);
  const [clientSearch, setClientSearch] = useState('');
  const [salesTaxRate, setSalesTaxRate] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendInvoiceEmail, setSendInvoiceEmail] = useState(true);
  const [error, setError] = useState('');
  const user = auth.currentUser;
  const navigate = useNavigate();

  const selectedLocation = selectedLocationIndex >= 0 ? locationData[selectedLocationIndex] : null;
  const selectedClient = selectedClientIndex >= 0 ? clientData[selectedClientIndex] : null;
  const clientEmail = selectedClient ? String(selectedClient[3] || '').trim() : '';
  const canEmailClient = Boolean(clientEmail);

  useEffect(() => {
    if (!user) return;

    let cancelled = false;

    async function loadInvoiceSeedData() {
      setLoading(true);
      setError('');
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/manager/new-invoice', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || 'Failed to load invoice setup data.');
        }

        const dataAPI = await response.json();
        if (cancelled) return;

        setInvoiceData((prev) => {
          const next = [...prev];
          next[2] = dataAPI[0];
          return next;
        });
        setClientData(dataAPI[1] || []);
        setLocationData(dataAPI[2] || []);
      } catch (err) {
        if (!cancelled) {
          console.error('Error fetching invoice setup data:', err);
          setError(String(err.message || err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadInvoiceSeedData();

    return () => {
      cancelled = true;
    };
  }, [user]);

  // Pulled out of the dependency array so the totals effect depends on the tip
  // value itself rather than on the whole invoiceData array it also writes to.
  const tipsAmount = invoiceData[10];

  useEffect(() => {
    const subtotal = roundMoney(
      invoiceItems.reduce((sum, item) => sum + (parseFloat(item[1]) || 0), 0)
    );
    const taxAmount = roundMoney(subtotal * salesTaxRate);
    const tips = roundMoney(tipsAmount);
    const total = roundMoney(subtotal + taxAmount + tips);

    setInvoiceData((prev) => {
      const next = [...prev];
      next[7] = subtotal.toFixed(2);
      next[8] = taxAmount.toFixed(2);
      next[9] = total.toFixed(2);
      return next;
    });
  }, [invoiceItems, salesTaxRate, tipsAmount]);

  useEffect(() => {
    if (!user || !selectedLocation) {
      setSalesTaxRate(0);
      setInvoiceData((prev) => {
        const next = [...prev];
        next[12] = '0';
        return next;
      });
      return;
    }

    let cancelled = false;

    async function loadSalesTaxRate() {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/manager/sales-tax-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify([selectedLocation[1], selectedLocation[2], selectedLocation[3]]),
        });

        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || 'Failed to load sales tax.');
        }

        const dataAPI = await response.json();
        if (cancelled) return;

        setSalesTaxRate(Number(dataAPI[0] || 0));
        setInvoiceData((prev) => {
          const next = [...prev];
          next[12] = dataAPI[1] || '0';
          return next;
        });
      } catch (err) {
        if (!cancelled) {
          console.error('Error fetching sales tax:', err);
          setSalesTaxRate(0);
          setError(String(err.message || err));
        }
      }
    }

    loadSalesTaxRate();

    return () => {
      cancelled = true;
    };
  }, [selectedLocation, user]);

  const taxPercentLabel = useMemo(
    () => (salesTaxRate * 100).toFixed(2).replace(/\.00$/, ''),
    [salesTaxRate]
  );

  const adjustForTimezone = (date) => {
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() + offset * 60000);
  };

  const handleClientSelection = (inputValue) => {
    setClientSearch(inputValue);
    const foundIndex = clientData.findIndex((client) => {
      const fullName = `${client[1] || ''} ${client[2] || ''}`.trim();
      return fullName === inputValue;
    });

    if (foundIndex === -1) {
      setSelectedClientIndex(-1);
      setSelectedLocationIndex(-1);
      setSalesTaxRate(0);
      setInvoiceData((prev) => {
        const next = [...prev];
        next[1] = '';
        next[3] = '';
        next[12] = '0';
        return next;
      });
      return;
    }

    const client = clientData[foundIndex];
    const locationIndex = locationData.findIndex((item) => item[0] === client[9]);

    setSelectedClientIndex(foundIndex);
    setSelectedLocationIndex(locationIndex);
    setInvoiceData((prev) => {
      const next = [...prev];
      next[1] = client[0];
      next[3] = client[9] || '';
      return next;
    });
  };

  const saveInvoice = async () => {
    if (!user) return;
    if (!invoiceData[1]) {
      setError('Select a client before saving the invoice.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/manager/update/new-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify([
          invoiceData,
          invoiceItems.filter((item) => item[0] || parseFloat(item[1]) > 0),
          { sendEmail: sendInvoiceEmail && canEmailClient },
        ]),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Failed to save invoice.');
      }
      if (result === 'true') {
        navigate('/invoice-dashboard');
        return;
      }
      throw new Error('Unexpected response while saving invoice.');
    } catch (err) {
      console.error('Error saving invoice:', err);
      setError(String(err.message || err));
    } finally {
      setSaving(false);
    }
  };

  const addItem = () => {
    setInvoiceItems((prev) => [...prev, [...EMPTY_ITEM]]);
  };

  const removeItem = (index) => {
    setInvoiceItems((prev) => (prev.length > 1 ? prev.filter((_item, i) => i !== index) : prev));
  };

  const updateItem = (index, itemIndex, value) => {
    setInvoiceItems((prev) => {
      const next = [...prev];
      next[index] = [...next[index]];
      next[index][itemIndex] = value;
      return next;
    });
  };

  const subtotal = Number(invoiceData[7] || 0);
  const salesTax = Number(invoiceData[8] || 0);
  const tips = Number(invoiceData[10] || 0);
  const totalDue = Number(invoiceData[9] || 0);
  const invoiceStatus = String(invoiceData[11] || 'pending').toLowerCase();
  const invoiceStatusLabel = invoiceStatus.charAt(0).toUpperCase() + invoiceStatus.slice(1);
  const clientName =
    selectedClientIndex >= 0
      ? `${clientData[selectedClientIndex][1] || ''} ${clientData[selectedClientIndex][2] || ''}`.trim()
      : '';

  if (loading) return <Spinner className="m-5" />;

  return (
    <div className="invoice-shell">
      <Helmet><title>ERP Demo | New Invoice</title></Helmet>

      <div className="invoice-toolbar">
        <div className="menu-toggle" onClick={toggleSidebar}><HamburgerMenu collapsed={collapsed} /></div>
        <div className="invoice-toolbar-copy">
          <h1>New Invoice</h1>
          <p>Fill in the details below — this is how the invoice will look once it is saved.</p>
        </div>
        <div className="invoice-toolbar-actions">
          <label className="invoice-send-toggle" title={canEmailClient ? undefined : 'This client has no email address on file.'}>
            <input
              type="checkbox"
              checked={sendInvoiceEmail && canEmailClient}
              disabled={!canEmailClient}
              onChange={(e) => setSendInvoiceEmail(e.target.checked)}
            />
            <span>
              {canEmailClient
                ? `Email invoice to ${clientEmail}`
                : selectedClient
                  ? 'No email on file for this client'
                  : 'Email invoice to client'}
            </span>
          </label>
          <button className="invoice-download-button" onClick={saveInvoice} disabled={saving}>
            {saving ? 'Saving…' : 'Save Invoice'}
          </button>
        </div>
      </div>

      {error ? <div className="invoice-alert">{error}</div> : null}

      <div className="invoice-card">
        <section className="invoice-header">
          <div className="invoice-brand">
            <div className="invoice-logo-wrap">
              <img src={`${process.env.PUBLIC_URL}/Demo_logo.png`} className="invoice-logo" alt="Demo logo" />
            </div>
            <div className="invoice-company">
              <h2>Demo Company</h2>
              <p>123 Demo St.</p>
              <p>Anytown, WA 00000</p>
              <p>(555) 000-0000</p>
            </div>
          </div>

          <div className="invoice-meta">
            <article className="invoice-meta-card">
              <span>Invoice Number</span>
              <div className="invoice-field-inline">
                <span className="invoice-field-prefix">#</span>
                <input
                  type="text"
                  name="InvoiceNum"
                  className="invoice-input invoice-input-strong"
                  value={invoiceData[2]}
                  onChange={(e) =>
                    setInvoiceData((prev) => {
                      const next = [...prev];
                      next[2] = e.target.value;
                      return next;
                    })
                  }
                />
              </div>
              <div className={`invoice-status-pill invoice-status-${invoiceStatus}`}>{invoiceStatusLabel}</div>
            </article>

            <article className="invoice-meta-card">
              <span>Date of Completion</span>
              <DatePicker
                selected={invoiceData[4] ? adjustForTimezone(new Date(invoiceData[4])) : null}
                onChange={(date) =>
                  setInvoiceData((prev) => {
                    const next = [...prev];
                    next[4] = date.toUTCString();
                    return next;
                  })
                }
                dateFormat="yyyy-MM-dd"
                className="invoice-input invoice-input-strong"
              />
              <div className="invoice-field-row">
                <span className="invoice-field-label">Due</span>
                <DatePicker
                  selected={invoiceData[5] ? adjustForTimezone(new Date(invoiceData[5])) : null}
                  onChange={(date) =>
                    setInvoiceData((prev) => {
                      const next = [...prev];
                      next[5] = date.toUTCString();
                      return next;
                    })
                  }
                  dateFormat="yyyy-MM-dd"
                  className="invoice-input"
                />
              </div>
            </article>
          </div>
        </section>

        <section className="invoice-highlights">
          <article className="invoice-highlight">
            <span>Subtotal</span>
            <strong>{formatCurrency(subtotal)}</strong>
          </article>
          <article className="invoice-highlight">
            <span>Sales Tax</span>
            <strong>{formatCurrency(salesTax)}</strong>
          </article>
          <article className="invoice-highlight">
            <span>Tax Rate</span>
            <strong>{taxPercentLabel}%</strong>
          </article>
          <article className="invoice-highlight">
            <span>Status</span>
            <strong className={`invoice-highlight-status invoice-status-${invoiceStatus}`}>{invoiceStatusLabel}</strong>
          </article>
          <article className="invoice-highlight">
            <span>Total Due</span>
            <strong>{formatCurrency(totalDue)}</strong>
          </article>
        </section>

        <section className="invoice-grid">
          <div className="invoice-section invoice-section-compact">
            <h3>Bill To</h3>
            <input
              className="invoice-input invoice-client-search"
              list="invoice-client-options"
              placeholder="Search clients…"
              value={clientSearch}
              onChange={(e) => handleClientSelection(e.target.value)}
            />
            <datalist id="invoice-client-options">
              {clientData.map((client, index) => {
                const value = client ? `${client[1] || ''} ${client[2] || ''}`.trim() : '';
                return <option key={index} value={value} />;
              })}
            </datalist>

            {/* The search box doubles as the name line of Bill To, so the
                client name is not printed twice. */}
            <div className="invoice-billto">
              {clientName ? (
                <>
                  <p>{selectedLocation ? selectedLocation[1] || '' : ''}</p>
                  <p>
                    {selectedLocation
                      ? `${selectedLocation[2] || ''}, WA ${selectedLocation[3] || ''}`
                      : ''}
                  </p>
                </>
              ) : (
                <p className="invoice-placeholder">Select a client to fill in the billing address.</p>
              )}
            </div>
          </div>

          <div className="invoice-side-stack">
            <div className="invoice-section">
              <h3>Totals</h3>
              <div className="invoice-totals">
                <div className="invoice-total-row">
                  <span>Subtotal</span>
                  <strong>{formatCurrency(subtotal)}</strong>
                </div>
                <div className="invoice-total-row">
                  <span>Sales Tax ({taxPercentLabel}%)</span>
                  <strong>{formatCurrency(salesTax)}</strong>
                </div>
                {tips > 0 ? (
                  <div className="invoice-total-row">
                    <span>Tips</span>
                    <strong>{formatCurrency(tips)}</strong>
                  </div>
                ) : null}
                <div className="invoice-total-row invoice-total-final">
                  <span>Total Due</span>
                  <strong className="invoice-total-due">{formatCurrency(totalDue)}</strong>
                </div>
              </div>
            </div>

            <div className="invoice-section">
              <h3>Payment Methods</h3>
              <ul className="invoice-payment-list">
                <li>Zelle: demo@example.com (Demo Company LLC)</li>
                <li>Debit or credit card available by text at (555) 000-0000. ( 3% surcharge applies )</li>
                <li>Cash or check accepted.</li>
              </ul>
            </div>
          </div>

          <div className="invoice-section">
            <h3>Line Items</h3>
            <table className="invoice-items-table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Price</th>
                  <th className="invoice-items-actions"><span className="visually-hidden">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {invoiceItems.map((item, index) => (
                  <tr key={index}>
                    <td>
                      <input
                        type="text"
                        name="description"
                        className="invoice-input"
                        placeholder="Describe the work…"
                        value={item[0]}
                        onChange={(e) => updateItem(index, 0, e.target.value)}
                      />
                    </td>
                    <td className="invoice-items-price">
                      <div className="invoice-price-cell">
                        <span className="invoice-field-prefix">$</span>
                        <input
                          type="text"
                          name="price"
                          inputMode="decimal"
                          className="invoice-input"
                          value={item[1]}
                          onChange={(e) => updateItem(index, 1, e.target.value)}
                        />
                      </div>
                    </td>
                    <td className="invoice-items-actions">
                      <button
                        type="button"
                        className="invoice-row-remove"
                        title="Remove this line"
                        disabled={invoiceItems.length === 1}
                        onClick={() => removeItem(index)}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" className="invoice-add-item" onClick={addItem}>
              + Add Item
            </button>
          </div>

          <div className="invoice-side-stack">
            <div className="invoice-section">
              <h3>Invoice Notes</h3>
              <p className="invoice-note">
                A late fee of 20% of the subtotal may apply if payment is not received by the due date.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default InvoiceNew;
