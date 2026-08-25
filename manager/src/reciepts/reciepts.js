import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Col, Form, Image, Row, Spinner } from 'react-bootstrap';
import heic2any from 'heic2any';
import { useNavigate } from 'react-router-dom';
import { createWorker } from 'tesseract.js';

import HamburgerMenu from '../Components/HamburgerMenu';
import { useAuth } from '../AuthContext';
import { CATEGORIES, parseReceiptText } from './receiptParser';

const CATEGORY_OPTIONS = CATEGORIES;

// One at a time: OCR runs in a single browser worker here, and spinning up
// several is slower on a phone, not faster. Photos still queue instantly so
// the user can keep shooting while earlier ones are read.
const SCAN_CONCURRENCY = 1;
const REQUIRED_FIELDS = ['expense_date', 'category', 'amount', 'description'];

const emptyFields = {
  expense_date: '',
  category: '',
  amount: '',
  description: '',
  vendor_name: '',
  subtotal: '',
  tax_amount: '',
  receipt_number: '',
  payment_method: '',
};

function todayIso() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function isHeicFile(file) {
  const name = String(file?.name || '').toLowerCase();
  const type = String(file?.type || '').toLowerCase();
  return type.includes('heic') || type.includes('heif') || name.endsWith('.heic') || name.endsWith('.heif');
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    // document.createElement, not `new Image()`: react-bootstrap's Image
    // component is imported into this module and shadows the DOM constructor.
    const image = document.createElement('img');
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Image decode failed'));
    };
    image.src = objectUrl;
  });
}

async function canvasConvertToJpeg(file) {
  if (typeof document === 'undefined') {
    throw new Error('Canvas conversion unavailable');
  }

  const image = await blobToImage(file);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas context unavailable');
  }
  context.drawImage(image, 0, 0);

  const jpegBlob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Canvas export failed'));
        }
      },
      'image/jpeg',
      0.92
    );
  });

  const baseName = String(file.name || 'receipt').replace(/\.(heic|heif)$/i, '');
  return new File([jpegBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
}

async function normalizeUploadFile(file) {
  if (!isHeicFile(file)) {
    return file;
  }

  try {
    return await canvasConvertToJpeg(file);
  } catch (nativeError) {
    try {
      const convertedBlob = await heic2any({
        blob: file,
        toType: 'image/jpeg',
        quality: 0.92,
      });
      const normalizedBlob = Array.isArray(convertedBlob) ? convertedBlob[0] : convertedBlob;
      const baseName = String(file.name || 'receipt').replace(/\.(heic|heif)$/i, '');
      return new File([normalizedBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
    } catch (libraryError) {
      throw new Error(
        `HEIC conversion failed: ${nativeError instanceof Error ? nativeError.message : nativeError}; ${
          libraryError instanceof Error ? libraryError.message : libraryError
        }`
      );
    }
  }
}

/** Runs at most `limit` async tasks at once, in the order they were added. */
function createTaskPool(limit) {
  let active = 0;
  const waiting = [];

  const runNext = () => {
    if (active >= limit || !waiting.length) return;
    const task = waiting.shift();
    active += 1;
    Promise.resolve()
      .then(task)
      .catch(() => {})
      .then(() => {
        active -= 1;
        runNext();
      });
  };

  return (task) => {
    waiting.push(task);
    runNext();
  };
}

const isComplete = (item) =>
  REQUIRED_FIELDS.every((field) => String(item.fields[field] || '').trim() !== '');

const isSavable = (item) => item.status === 'ready' && isComplete(item);

const STATUS_BADGES = {
  pending: { bg: 'secondary', label: 'Queued' },
  reading: { bg: 'info', label: 'Reading…' },
  ready: { bg: 'primary', label: 'Ready' },
  saving: { bg: 'info', label: 'Saving…' },
  saved: { bg: 'success', label: 'Saved' },
  error: { bg: 'danger', label: 'Failed' },
};

/** A field the scanner is unsure about, so the user knows what to double-check. */
const needsCheck = (item, field) => item.confidence?.[field] === 'low';

function ReceiptScanner({ toggleSidebar, collapsed }) {
  const cameraRef = useRef(null);
  const libraryRef = useRef(null);
  const workerRef = useRef(null);
  const nextIdRef = useRef(1);
  const scheduleScanRef = useRef(null);
  if (!scheduleScanRef.current) {
    scheduleScanRef.current = createTaskPool(SCAN_CONCURRENCY);
  }

  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const [queue, setQueue] = useState([]);
  const [recentReceipts, setRecentReceipts] = useState([]);
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [deletingReceiptId, setDeletingReceiptId] = useState(null);
  const [savingAll, setSavingAll] = useState(false);
  const [bulkCategory, setBulkCategory] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const queueRef = useRef(queue);
  queueRef.current = queue;

  useEffect(
    () => () => {
      if (workerRef.current) {
        workerRef.current.terminate().catch(() => {});
        workerRef.current = null;
      }
    },
    []
  );

  const previewUrlsRef = useRef(new Set());
  useEffect(
    () => () => {
      previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      previewUrlsRef.current.clear();
    },
    []
  );

  const updateItem = useCallback((id, patch) => {
    setQueue((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  }, []);

  const updateFields = useCallback((id, patch) => {
    setQueue((current) =>
      current.map((item) => (item.id === id ? { ...item, fields: { ...item.fields, ...patch } } : item))
    );
  }, []);

  /* ─────── Recent receipts ─────── */
  useEffect(() => {
    if (authLoading || !user) return undefined;

    let cancelled = false;

    async function loadReceipts() {
      try {
        setLoadingReceipts(true);
        const token = await user.getIdToken();
        const response = await fetch('/api/manager/receipts', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const payload = await response.json().catch(() => []);
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load receipts.');
        }
        if (cancelled) return;
        const rows = Array.isArray(payload) ? payload : [];
        const [, ...dataRows] = rows;
        setRecentReceipts(
          dataRows
            .map((row) => ({
              id: row[0],
              expense_date: row[1],
              category: row[2],
              amount: row[3],
              description: row[4],
            }))
            .sort((a, b) => String(b.expense_date || '').localeCompare(String(a.expense_date || '')))
            .slice(0, 8)
        );
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to load receipts:', err);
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

  /* ─────── Scanning ─────── */
  const scanItem = useCallback(
    async (id, file) => {
      updateItem(id, { status: 'reading', error: '' });
      try {
        // The demo has no backend to OCR on, so receipts are read in the
        // browser and parsed with the same rules the server uses.
        if (!workerRef.current) {
          workerRef.current = await createWorker('eng');
        }
        const { data } = await workerRef.current.recognize(file);
        const text = data?.text || '';
        const payload = { ...parseReceiptText(text), ocr_raw: text };

        setQueue((current) =>
          current.map((item) => {
            if (item.id !== id) return item;
            const scanned = Object.fromEntries(
              Object.keys(emptyFields).map((key) => [key, payload[key] || item.fields[key] || ''])
            );
            return {
              ...item,
              status: 'ready',
              fields: scanned,
              confidence: payload.confidence || {},
              ocrText: payload.ocr_raw || '',
            };
          })
        );
      } catch (err) {
        console.error('OCR error:', err);
        // A failed scan is not a dead end: the row stays editable so the
        // receipt can still be typed in and saved with the rest of the batch.
        updateItem(id, {
          status: 'ready',
          error: `Could not read this receipt automatically (${err.message || err}). Enter the values below.`,
        });
      }
    },
    [updateItem]
  );

  const handleFiles = useCallback(
    (event) => {
      const input = event.target;
      const chosen = Array.from(input.files || []);
      input.value = '';
      if (!chosen.length) return;

      setError('');
      setSuccess('');

      // Rows appear immediately and the slow work (HEIC conversion, then the
      // scan itself) happens in the pool, so picking ten photos does not lock
      // up the page before the first one shows.
      chosen.forEach((rawFile) => {
        const id = nextIdRef.current;
        nextIdRef.current += 1;

        setQueue((current) => [
          ...current,
          {
            id,
            file: null,
            previewUrl: '',
            name: rawFile.name || `receipt-${id}`,
            status: 'pending',
            error: '',
            fields: { ...emptyFields },
            confidence: {},
            ocrText: '',
            savedId: null,
            expanded: false,
          },
        ]);

        scheduleScanRef.current(async () => {
          let file;
          try {
            file = await normalizeUploadFile(rawFile);
          } catch (err) {
            console.error('Image conversion failed:', err);
            updateItem(id, {
              status: 'error',
              error: `Could not read this image (${err.message || err}). Try a JPEG or PNG.`,
            });
            return;
          }

          const previewUrl = URL.createObjectURL(file);
          previewUrlsRef.current.add(previewUrl);
          updateItem(id, { file, previewUrl });
          await scanItem(id, file);
        });
      });
    },
    [scanItem, updateItem]
  );

  // Not every expense comes with a receipt to photograph -- cash tips, online
  // charges, a receipt that went missing. This queues a blank row that behaves
  // like a scanned one from here on.
  const addManualReceipt = useCallback(() => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;

    setError('');
    setSuccess('');
    setQueue((current) => [
      ...current,
      {
        id,
        file: null,
        previewUrl: '',
        name: 'Entered by hand',
        manual: true,
        status: 'ready',
        error: '',
        fields: { ...emptyFields },
        confidence: {},
        ocrText: '',
        savedId: null,
        expanded: false,
      },
    ]);
  }, []);

  const removeItem = useCallback((id) => {
    setQueue((current) => {
      const target = current.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return current.filter((item) => item.id !== id);
    });
  }, []);

  const retryItem = useCallback(
    (id) => {
      const target = queueRef.current.find((item) => item.id === id);
      if (!target?.file) return;
      updateItem(id, { status: 'pending', error: '' });
      scheduleScanRef.current(() => scanItem(id, target.file));
    },
    [scanItem, updateItem]
  );

  /* ─────── Saving ─────── */
  const saveItem = useCallback(
    async (id) => {
      const target = queueRef.current.find((item) => item.id === id);
      if (!target || !isComplete(target)) return false;

      updateItem(id, { status: 'saving', error: '' });
      try {
        const token = await user.getIdToken();
        const selectedItem = {
          ...target.fields,
          amount: String(target.fields.amount),
          ocr_text: target.ocrText || '',
        };

        // A receipt typed in by hand has no image to attach, so it goes up as
        // plain JSON; the server stores the row either way.
        let requestOptions;
        if (target.file) {
          const body = new FormData();
          body.append('selectedItem', JSON.stringify(selectedItem));
          body.append('receiptImage', target.file, target.file.name || 'receipt');
          requestOptions = {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body,
          };
        } else {
          requestOptions = {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ selectedItem }),
          };
        }

        const response = await fetch('/api/manager/update/receipts', requestOptions);

        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to save expense.');
        }

        const createdId = payload?.return || `new-${Date.now()}-${id}`;
        updateItem(id, { status: 'saved', savedId: createdId, expanded: false });
        setRecentReceipts((current) =>
          [
            {
              id: createdId,
              expense_date: target.fields.expense_date,
              category: target.fields.category,
              amount: target.fields.amount,
              description: target.fields.description,
            },
            ...current,
          ].slice(0, 8)
        );
        return true;
      } catch (err) {
        console.error('Expense save failed:', err);
        updateItem(id, { status: 'ready', error: String(err.message || err) });
        return false;
      }
    },
    [updateItem, user]
  );

  const handleSaveAll = useCallback(async () => {
    const savable = queueRef.current.filter(isSavable);
    if (!savable.length) return;

    setSavingAll(true);
    setError('');
    setSuccess('');

    let saved = 0;
    // Saved one at a time so a mid-batch failure leaves the rest of the queue
    // intact and clearly marked instead of silently dropping receipts.
    for (const item of savable) {
      // eslint-disable-next-line no-await-in-loop
      if (await saveItem(item.id)) saved += 1;
    }

    setSavingAll(false);
    if (saved) {
      setSuccess(`Saved ${saved} receipt${saved === 1 ? '' : 's'}.`);
    }
    if (saved < savable.length) {
      setError(`${savable.length - saved} receipt(s) could not be saved. See the rows marked below.`);
    }
  }, [saveItem]);

  const clearSaved = useCallback(() => {
    setQueue((current) => {
      current
        .filter((item) => item.status === 'saved')
        .forEach((item) => {
          if (item.previewUrl) {
            URL.revokeObjectURL(item.previewUrl);
            previewUrlsRef.current.delete(item.previewUrl);
          }
        });
      return current.filter((item) => item.status !== 'saved');
    });
    setSuccess('');
  }, []);

  const applyBulkCategory = useCallback(() => {
    if (!bulkCategory) return;
    setQueue((current) =>
      current.map((item) =>
        item.status === 'saved' || item.status === 'saving'
          ? item
          : { ...item, fields: { ...item.fields, category: bulkCategory } }
      )
    );
  }, [bulkCategory]);

  const handleDeleteReceipt = useCallback(
    async (receiptId) => {
      if (!user || deletingReceiptId === receiptId) return;
      if (!window.confirm('Delete this receipt record?')) return;

      try {
        setDeletingReceiptId(receiptId);
        setError('');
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
        setRecentReceipts((current) => current.filter((receipt) => receipt.id !== receiptId));
        setSuccess('Receipt deleted.');
      } catch (err) {
        console.error('Receipt delete failed:', err);
        setError(String(err.message || err));
      } finally {
        setDeletingReceiptId(null);
      }
    },
    [deletingReceiptId, user]
  );

  const counts = useMemo(() => {
    const scanning = queue.filter((item) => item.status === 'pending' || item.status === 'reading').length;
    const savedCount = queue.filter((item) => item.status === 'saved').length;
    const readyCount = queue.filter(isSavable).length;
    const incomplete = queue.filter((item) => item.status === 'ready' && !isComplete(item)).length;
    const batchTotal = queue
      .filter((item) => item.status !== 'saved')
      .reduce((sum, item) => sum + (parseFloat(item.fields.amount) || 0), 0);
    return { scanning, savedCount, readyCount, incomplete, batchTotal };
  }, [queue]);

  const busy = authLoading || savingAll;

  const renderItem = (item) => {
    const badge = STATUS_BADGES[item.status] || STATUS_BADGES.pending;
    const scanning = item.status === 'pending' || item.status === 'reading';
    const locked = item.status === 'saved' || item.status === 'saving';
    const missing = item.status === 'ready' && !isComplete(item);

    return (
      <Card key={item.id} className={`mb-3 ${item.status === 'saved' ? 'border-success' : ''}`}>
        <Card.Body className="p-3">
          <Row className="g-3 align-items-start">
            <Col xs={3} sm={2}>
              {item.previewUrl ? (
                <Image src={item.previewUrl} thumbnail className="w-100" alt={item.name} />
              ) : (
                <div className="border rounded d-flex align-items-center justify-content-center text-center text-muted small p-2" style={{ aspectRatio: '3 / 4' }}>
                  {item.manual ? 'No photo' : '…'}
                </div>
              )}
            </Col>

            <Col xs={9} sm={10}>
              <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                <Badge bg={badge.bg}>{badge.label}</Badge>
                {scanning ? <Spinner animation="border" size="sm" /> : null}
                {missing ? <Badge bg="warning" text="dark">Needs info</Badge> : null}
                <span className="text-muted small text-truncate" style={{ maxWidth: 220 }}>{item.name}</span>
                <div className="ms-auto d-flex gap-2">
                  {item.status === 'error' && item.file ? (
                    <Button size="sm" variant="outline-secondary" onClick={() => retryItem(item.id)}>
                      Retry
                    </Button>
                  ) : null}
                  {item.status === 'ready' ? (
                    <>
                      {item.file ? (
                        <Button size="sm" variant="outline-secondary" onClick={() => retryItem(item.id)}>
                          Rescan
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={!isComplete(item) || busy}
                        onClick={() => saveItem(item.id)}
                      >
                        Save
                      </Button>
                    </>
                  ) : null}
                  {item.savedId ? (
                    <Button size="sm" variant="outline-secondary" onClick={() => navigate(`/receipts/${item.savedId}`)}>
                      View
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline-danger"
                    disabled={item.status === 'saving'}
                    onClick={() => removeItem(item.id)}
                  >
                    Remove
                  </Button>
                </div>
              </div>

              {item.error ? <Alert variant="warning" className="py-2 px-3 small mb-2">{item.error}</Alert> : null}

              <Row className="g-2">
                <Col xs={6} md={3}>
                  <Form.Label className="small mb-1">
                    Date {needsCheck(item, 'expense_date') ? <Badge bg="warning" text="dark">check</Badge> : null}
                  </Form.Label>
                  <div className="d-flex gap-1">
                    <Form.Control
                      size="sm"
                      type="date"
                      value={item.fields.expense_date}
                      disabled={locked}
                      isInvalid={item.status === 'ready' && !item.fields.expense_date}
                      className={needsCheck(item, 'expense_date') ? 'border-warning' : ''}
                      onChange={(e) => updateFields(item.id, { expense_date: e.target.value })}
                    />
                    {!item.fields.expense_date && !locked ? (
                      <Button
                        size="sm"
                        variant="outline-secondary"
                        title="Use today's date"
                        onClick={() => updateFields(item.id, { expense_date: todayIso() })}
                      >
                        Today
                      </Button>
                    ) : null}
                  </div>
                </Col>

                <Col xs={6} md={3}>
                  <Form.Label className="small mb-1">
                    Amount {needsCheck(item, 'amount') ? <Badge bg="warning" text="dark">check</Badge> : null}
                  </Form.Label>
                  <Form.Control
                    size="sm"
                    type="number"
                    step="0.01"
                    value={item.fields.amount}
                    disabled={locked}
                    isInvalid={item.status === 'ready' && !item.fields.amount}
                    className={needsCheck(item, 'amount') ? 'border-warning' : ''}
                    onChange={(e) => updateFields(item.id, { amount: e.target.value })}
                  />
                </Col>

                <Col xs={12} md={3}>
                  <Form.Label className="small mb-1">
                    Category {needsCheck(item, 'category') ? <Badge bg="warning" text="dark">check</Badge> : null}
                  </Form.Label>
                  <Form.Select
                    size="sm"
                    value={item.fields.category}
                    disabled={locked}
                    isInvalid={item.status === 'ready' && !item.fields.category}
                    className={needsCheck(item, 'category') ? 'border-warning' : ''}
                    onChange={(e) => updateFields(item.id, { category: e.target.value })}
                  >
                    <option value="">Select category</option>
                    {CATEGORY_OPTIONS.map((category) => (
                      <option key={category} value={category}>{category}</option>
                    ))}
                  </Form.Select>
                </Col>

                <Col xs={12} md={3}>
                  <Form.Label className="small mb-1">
                    Vendor {needsCheck(item, 'vendor_name') ? <Badge bg="warning" text="dark">check</Badge> : null}
                  </Form.Label>
                  <Form.Control
                    size="sm"
                    value={item.fields.vendor_name}
                    disabled={locked}
                    className={needsCheck(item, 'vendor_name') ? 'border-warning' : ''}
                    onChange={(e) => updateFields(item.id, { vendor_name: e.target.value })}
                  />
                </Col>

                <Col xs={12}>
                  <Form.Label className="small mb-1">Description</Form.Label>
                  <Form.Control
                    size="sm"
                    value={item.fields.description}
                    disabled={locked}
                    isInvalid={item.status === 'ready' && !item.fields.description.trim()}
                    onChange={(e) => updateFields(item.id, { description: e.target.value })}
                  />
                </Col>
              </Row>

              {item.expanded ? (
                <Row className="g-2 mt-1">
                  <Col xs={6} md={3}>
                    <Form.Label className="small mb-1">Subtotal</Form.Label>
                    <Form.Control
                      size="sm"
                      type="number"
                      step="0.01"
                      value={item.fields.subtotal}
                      disabled={locked}
                      onChange={(e) => updateFields(item.id, { subtotal: e.target.value })}
                    />
                  </Col>
                  <Col xs={6} md={3}>
                    <Form.Label className="small mb-1">Tax</Form.Label>
                    <Form.Control
                      size="sm"
                      type="number"
                      step="0.01"
                      value={item.fields.tax_amount}
                      disabled={locked}
                      onChange={(e) => updateFields(item.id, { tax_amount: e.target.value })}
                    />
                  </Col>
                  <Col xs={6} md={3}>
                    <Form.Label className="small mb-1">Receipt #</Form.Label>
                    <Form.Control
                      size="sm"
                      value={item.fields.receipt_number}
                      disabled={locked}
                      onChange={(e) => updateFields(item.id, { receipt_number: e.target.value })}
                    />
                  </Col>
                  <Col xs={6} md={3}>
                    <Form.Label className="small mb-1">Payment</Form.Label>
                    <Form.Control
                      size="sm"
                      value={item.fields.payment_method}
                      disabled={locked}
                      onChange={(e) => updateFields(item.id, { payment_method: e.target.value })}
                    />
                  </Col>
                  {item.ocrText ? (
                    <Col xs={12}>
                      <Form.Label className="small mb-1">Scanned text</Form.Label>
                      <Form.Control as="textarea" rows={6} value={item.ocrText} readOnly className="small" />
                    </Col>
                  ) : null}
                </Row>
              ) : null}

              <Button
                size="sm"
                variant="link"
                className="px-0 mt-1"
                onClick={() => updateItem(item.id, { expanded: !item.expanded })}
              >
                {item.expanded ? 'Hide details' : 'More details'}
              </Button>
            </Col>
          </Row>
        </Card.Body>
      </Card>
    );
  };

  return (
    <div>
      <div className="d-flex justify-content-center p-4">
        <Card className="w-100" style={{ maxWidth: 1100 }}>
          <Card.Body>
            <div className="d-flex align-items-center gap-3 mb-3">
              <div className="menu-toggle" onClick={toggleSidebar}><HamburgerMenu collapsed={collapsed} /></div>
              <Card.Title className="mb-0">Receipt Scanner</Card.Title>
            </div>
            <Card.Text className="text-muted">
              Add as many receipts as you like — they are read in the background while you keep shooting.
              Fields the scanner is unsure about are marked <Badge bg="warning" text="dark">check</Badge>, so
              you only need to review those.
            </Card.Text>

            {error ? <Alert variant="warning" onClose={() => setError('')} dismissible>{error}</Alert> : null}
            {success ? <Alert variant="success" onClose={() => setSuccess('')} dismissible>{success}</Alert> : null}

            <input
              ref={cameraRef}
              type="file"
              accept="image/*,.heic,.heif"
              capture="environment"
              className="d-none"
              onChange={handleFiles}
            />
            <input
              ref={libraryRef}
              type="file"
              accept="image/*,.heic,.heif"
              multiple
              className="d-none"
              onChange={handleFiles}
            />

            <div className="d-flex flex-wrap gap-2 align-items-center mb-3">
              <Button onClick={() => cameraRef.current?.click()}>Take Photo</Button>
              <Button variant="outline-primary" onClick={() => libraryRef.current?.click()}>
                Add Photos
              </Button>
              <Button variant="outline-secondary" onClick={addManualReceipt}>
                No Photo
              </Button>

              <div className="d-flex gap-1 align-items-center ms-md-2">
                <Form.Select
                  size="sm"
                  style={{ width: 210 }}
                  value={bulkCategory}
                  onChange={(e) => setBulkCategory(e.target.value)}
                >
                  <option value="">Set category for all…</option>
                  {CATEGORY_OPTIONS.map((category) => (
                    <option key={category} value={category}>{category}</option>
                  ))}
                </Form.Select>
                <Button size="sm" variant="outline-secondary" disabled={!bulkCategory} onClick={applyBulkCategory}>
                  Apply
                </Button>
              </div>

              <div className="ms-auto d-flex gap-2">
                {counts.savedCount ? (
                  <Button variant="outline-secondary" onClick={clearSaved}>
                    Clear {counts.savedCount} saved
                  </Button>
                ) : null}
                <Button
                  variant="success"
                  disabled={!counts.readyCount || busy}
                  onClick={handleSaveAll}
                >
                  {savingAll ? (
                    <>
                      <Spinner as="span" animation="border" size="sm" /> Saving…
                    </>
                  ) : (
                    `Save All (${counts.readyCount})`
                  )}
                </Button>
              </div>
            </div>

            {queue.length ? (
              <div className="text-muted small mb-3">
                {counts.scanning ? `${counts.scanning} scanning · ` : ''}
                {counts.readyCount} ready
                {counts.incomplete ? ` · ${counts.incomplete} need info` : ''}
                {counts.savedCount ? ` · ${counts.savedCount} saved` : ''}
                {counts.batchTotal ? ` · batch total $${counts.batchTotal.toFixed(2)}` : ''}
              </div>
            ) : null}

            {queue.length ? (
              queue.map(renderItem)
            ) : (
              <div className="border border-secondary rounded p-5 text-center text-muted">
                No receipts queued. Take a photo or add images to get started.
              </div>
            )}

            <hr className="my-4" />

            <div>
              <div className="d-flex justify-content-between align-items-center mb-3">
                <div>
                  <h5 className="mb-1">Recent Receipts</h5>
                  <div className="text-muted small">Latest saved expenses from the receipts table.</div>
                </div>
                {loadingReceipts ? <Spinner animation="border" size="sm" /> : null}
              </div>

              {recentReceipts.length ? (
                <div className="table-responsive">
                  <table className="table table-sm align-middle mb-0">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Category</th>
                        <th>Description</th>
                        <th className="text-end">Amount</th>
                        <th className="text-end">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentReceipts.map((receipt) => (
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
                          <td>{receipt.expense_date || 'N/A'}</td>
                          <td>{receipt.category || 'Uncategorized'}</td>
                          <td>{receipt.description || 'No description'}</td>
                          <td className="text-end">{receipt.amount || '0.00'}</td>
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
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-muted">No receipts saved yet.</div>
              )}
            </div>
          </Card.Body>
        </Card>
      </div>
    </div>
  );
}

export default ReceiptScanner;
