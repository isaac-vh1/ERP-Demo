import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Form, InputGroup, Spinner, Table } from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';

import './Receipts.css';
import HamburgerMenu from '../Components/HamburgerMenu';
import useScrollRestoration from '../Components/useScrollRestoration';
import { useAuth } from '../AuthContext';

const CURRENT_YEAR = String(new Date().getFullYear());
const ALL_YEARS = 'all';
const ALL_CATEGORIES = 'all';
const UNCATEGORIZED = 'Uncategorized';

// expense_date arrives as a plain ISO date string (YYYY-MM-DD), so both the
// year and the display date come straight off the string. Going through Date
// would shift receipts near midnight into the wrong day, and near New Year
// into the wrong year.
const receiptYear = (receipt) => String(receipt.expense_date || '').slice(0, 4);

const receiptCategory = (receipt) => receipt.category || UNCATEGORIZED;

function formatDate(value) {
  const parts = String(value || '').slice(0, 10).split('-');
  if (parts.length !== 3 || !parts[0]) return value || 'N/A';
  return `${Number(parts[1])}/${Number(parts[2])}/${parts[0]}`;
}

function formatCurrency(value) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

// A colour per category so a year's worth of receipts can be scanned by eye
// instead of read line by line.
const CATEGORY_BADGES = {
  'Fuel': { bg: 'warning', text: 'dark' },
  'Meals': { bg: 'info', text: 'dark' },
  'Supplies': { bg: 'secondary', text: 'light' },
  'Materials and Supplies': { bg: 'success', text: 'light' },
  'Equipment and Tools': { bg: 'primary', text: 'light' },
  'Insurance': { bg: 'dark', text: 'light' },
  'Licenses': { bg: 'light', text: 'dark' },
  'Dump Waste': { bg: 'danger', text: 'light' },
};

const categoryBadge = (category) =>
  CATEGORY_BADGES[category] || { bg: 'light', text: 'dark' };

function ReceiptsTablePage({ toggleSidebar, collapsed }) {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [receipts, setReceipts] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [yearFilter, setYearFilter] = useState(CURRENT_YEAR);
  const [categoryFilter, setCategoryFilter] = useState(ALL_CATEGORIES);
  const [loadingReceipts, setLoadingReceipts] = useState(true);
  const [deletingReceiptId, setDeletingReceiptId] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  // Puts the list back where it was when returning from a receipt.
  const scrollAnchor = useScrollRestoration(!loadingReceipts);

  useEffect(() => {
    if (authLoading || !user) return;

    let cancelled = false;

    async function loadReceipts() {
      try {
        setLoadingReceipts(true);
        setError('');
        const token = await user.getIdToken();
        const response = await fetch('/api/manager/receipts', {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        const payload = await response.json().catch(() => []);
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load receipts.');
        }
        if (cancelled) return;
        const rows = Array.isArray(payload) ? payload : [];
        const [, ...dataRows] = rows;
        setReceipts(
          dataRows
            .map((row) => ({
              id: row[0],
              expense_date: row[1],
              category: row[2],
              amount: row[3],
              description: row[4],
              vendor_name: row[5],
            }))
            .sort((a, b) => String(b.expense_date || '').localeCompare(String(a.expense_date || '')))
        );
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to load receipts:', err);
          setError(String(err.message || err));
        }
      } finally {
        if (!cancelled) {
          setLoadingReceipts(false);
        }
      }
    }

    loadReceipts();

    return () => {
      cancelled = true;
    };
  }, [authLoading, user]);

  const searched = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase();
    if (!normalizedSearch) {
      return receipts;
    }

    return receipts.filter((receipt) => {
      const fields = [
        receipt.expense_date,
        receipt.category,
        receipt.vendor_name,
        receipt.description,
        String(receipt.amount ?? ''),
      ];
      return fields.some((field) => String(field || '').toLowerCase().includes(normalizedSearch));
    });
  }, [receipts, searchTerm]);

  const yearFiltered = useMemo(
    () =>
      searched.filter(
        (receipt) => yearFilter === ALL_YEARS || receiptYear(receipt) === yearFilter
      ),
    [searched, yearFilter]
  );

  const filteredReceipts = useMemo(
    () =>
      yearFiltered.filter(
        (receipt) => categoryFilter === ALL_CATEGORIES || receiptCategory(receipt) === categoryFilter
      ),
    [yearFiltered, categoryFilter]
  );

  // The current year is always offered, so the default selection is never an
  // empty dropdown before the first receipt of the year is scanned.
  const availableYears = useMemo(
    () =>
      Array.from(
        new Set([CURRENT_YEAR, ...receipts.map(receiptYear).filter(Boolean)])
      ).sort((a, b) => Number(b) - Number(a)),
    [receipts]
  );

  // Listed across every year so switching years never leaves the dropdown
  // pointing at a category that is not in the list.
  const availableCategories = useMemo(
    () => Array.from(new Set(receipts.map(receiptCategory))).sort(),
    [receipts]
  );

  const hiddenByYear = yearFilter === ALL_YEARS ? 0 : searched.length - yearFiltered.length;

  // The breakdown covers the whole year even when one category is selected, so
  // the tiles stay usable as a way to switch between them.
  const byCategory = useMemo(() => {
    const totals = new Map();
    yearFiltered.forEach((receipt) => {
      const amount = Number(receipt.amount) || 0;
      totals.set(receiptCategory(receipt), (totals.get(receiptCategory(receipt)) || 0) + amount);
    });
    return [...totals.entries()].sort((a, b) => b[1] - a[1]);
  }, [yearFiltered]);

  const total = useMemo(
    () => filteredReceipts.reduce((sum, receipt) => sum + (Number(receipt.amount) || 0), 0),
    [filteredReceipts]
  );

  const toggleCategory = (category) =>
    setCategoryFilter((current) => (current === category ? ALL_CATEGORIES : category));

  const yearLabel = yearFilter === ALL_YEARS ? 'all years' : yearFilter;
  const categoryLabel = categoryFilter === ALL_CATEGORIES ? '' : `${categoryFilter} · `;
  const countLabel = `${filteredReceipts.length} receipt${filteredReceipts.length === 1 ? '' : 's'}`;

  const handleDeleteReceipt = async (receiptId) => {
    if (!user || deletingReceiptId === receiptId) return;
    if (!window.confirm('Delete this receipt record?')) {
      return;
    }

    try {
      setDeletingReceiptId(receiptId);
      setError('');
      setSuccess('');
      const token = await user.getIdToken();
      const response = await fetch('/api/manager/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(['receipts', receiptId]),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || 'Failed to delete receipt.');
      }
      setReceipts((current) => current.filter((receipt) => receipt.id !== receiptId));
      setSuccess('Receipt deleted.');
    } catch (err) {
      console.error('Receipt delete failed:', err);
      setError(String(err.message || err));
    } finally {
      setDeletingReceiptId(null);
    }
  };

  return (
    <div ref={scrollAnchor}>
      <div className="d-flex justify-content-center p-4">
        <div className="w-100" style={{ maxWidth: 1180 }}>
          <div className="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-3">
            <div className="menu-toggle" onClick={toggleSidebar}><HamburgerMenu collapsed={collapsed} /></div>
            <div>
              <h2 className="mb-1">Receipts</h2>
              <div className="text-muted">
                {loadingReceipts ? 'Loading receipts…' : `${countLabel} · ${categoryLabel}${yearLabel}`}
              </div>
            </div>
            <Button onClick={() => navigate('/receipts/new')}>New Receipt</Button>
          </div>

          <InputGroup className="mb-3">
            <Form.Control
              placeholder="Search by date, category, vendor, description, or amount"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
            />
            <Form.Select
              aria-label="Filter receipts by category"
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value)}
              style={{ maxWidth: 220 }}
            >
              <option value={ALL_CATEGORIES}>All categories</option>
              {availableCategories.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </Form.Select>
            <Form.Select
              aria-label="Filter receipts by year"
              value={yearFilter}
              onChange={(event) => setYearFilter(event.target.value)}
              style={{ maxWidth: 160 }}
            >
              {availableYears.map((year) => (
                <option key={year} value={year}>{year}</option>
              ))}
              <option value={ALL_YEARS}>All years</option>
            </Form.Select>
          </InputGroup>

          {hiddenByYear > 0 ? (
            <div className="receipts-year-hint mb-3">
              {`${hiddenByYear} receipt${hiddenByYear === 1 ? '' : 's'} from other years ${hiddenByYear === 1 ? 'is' : 'are'} hidden.`}
              <Button
                variant="link"
                size="sm"
                className="p-0 ms-2 align-baseline"
                onClick={() => setYearFilter(ALL_YEARS)}
              >
                Show all years
              </Button>
            </div>
          ) : null}

          {error ? <Alert variant="warning" dismissible onClose={() => setError('')}>{error}</Alert> : null}
          {success ? <Alert variant="success" dismissible onClose={() => setSuccess('')}>{success}</Alert> : null}

          {!loadingReceipts && byCategory.length ? (
            <div className="receipts-summary mb-3">
              <div className="receipts-total">
                <span>Total spend · {categoryLabel}{yearLabel}</span>
                <strong>{formatCurrency(total)}</strong>
              </div>
              <div className="receipts-category-tiles">
                {byCategory.map(([category, amount]) => (
                  <button
                    key={category}
                    type="button"
                    className={`receipts-category-tile${categoryFilter === category ? ' is-active' : ''}`}
                    aria-pressed={categoryFilter === category}
                    onClick={() => toggleCategory(category)}
                  >
                    <span>{category}</span>
                    <strong>{formatCurrency(amount)}</strong>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="bg-white rounded shadow-sm p-3">
            {loadingReceipts ? (
              <div className="d-flex align-items-center gap-2 text-muted">
                <Spinner animation="border" size="sm" />
                <span>Loading receipt records...</span>
              </div>
            ) : filteredReceipts.length ? (
              <div className="table-responsive">
                <Table hover className="align-middle mb-0 receipts-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Category</th>
                      <th>Vendor</th>
                      <th>Description</th>
                      <th className="text-end">Total</th>
                      <th className="text-end">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredReceipts.map((receipt) => {
                      const badge = categoryBadge(receipt.category);
                      return (
                        <tr
                          key={receipt.id}
                          role="button"
                          tabIndex={0}
                          style={{ cursor: 'pointer' }}
                          onClick={() => navigate(`/receipts/${receipt.id}`)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              navigate(`/receipts/${receipt.id}`);
                            }
                          }}
                        >
                          <td className="receipts-date">{formatDate(receipt.expense_date)}</td>
                          <td>
                            <Badge bg={badge.bg} text={badge.text}>
                              {receipt.category || 'Uncategorized'}
                            </Badge>
                          </td>
                          <td>{receipt.vendor_name || <span className="text-muted">Not provided</span>}</td>
                          <td className="receipts-description" title={receipt.description || ''}>
                            {receipt.description || <span className="text-muted">No description</span>}
                          </td>
                          <td className="text-end receipts-amount">{formatCurrency(receipt.amount)}</td>
                          <td className="text-end">
                            <Button
                              size="sm"
                              variant="outline-danger"
                              disabled={deletingReceiptId === receipt.id}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleDeleteReceipt(receipt.id);
                              }}
                            >
                              {deletingReceiptId === receipt.id ? 'Deleting…' : 'Delete'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              </div>
            ) : (
              <div className="text-muted">
                {receipts.length
                  ? `No receipts matched ${categoryLabel}${yearLabel}.`
                  : 'No receipts saved yet.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ReceiptsTablePage;
