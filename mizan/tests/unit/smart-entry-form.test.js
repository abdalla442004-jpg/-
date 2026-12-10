// Smart entry form copy (src/ui/forms/smartEntryForm.js): Arabic number forms for the saved toast, the review title
// and the warning about items that could not be understood (1, 2, 3-10, 11 and more), in the user's digits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { savedMessage, foundMessage, droppedMessage } from '../../src/ui/forms/smartEntryForm.js';
import { setFormatOptions, getFormatOptions } from '../../src/ui/format.js';

test('smart entry: the review title counts drafts the Arabic way', () => {
  assert.equal(foundMessage(1), 'لقيت معاملة واحدة، راجعها قبل الحفظ');
  assert.equal(foundMessage(2), 'لقيت معاملتين، راجعهم قبل الحفظ');
  assert.equal(foundMessage(3), 'لقيت 3 معاملات، راجعهم قبل الحفظ');
  assert.equal(foundMessage(10), 'لقيت 10 معاملات، راجعهم قبل الحفظ');
  assert.equal(foundMessage(11), 'لقيت 11 معاملة، راجعهم قبل الحفظ');
  assert.equal(foundMessage(25), 'لقيت 25 معاملة، راجعهم قبل الحفظ');
  for (const n of [2, 3, 11]) assert.doesNotMatch(foundMessage(n), /2 معاملات|معاملات، راجعها/, String(n));
});

test('smart entry: the ignored-items warning counts items and keeps its pronouns plural from two on', () => {
  assert.equal(droppedMessage(1), 'في عنصر واحد مقدرناش نفهمه فاتجاهلناه.');
  assert.equal(droppedMessage(2), 'في عنصرين مقدرناش نفهمهم فاتجاهلناهم.');
  assert.equal(droppedMessage(3), 'في 3 عناصر مقدرناش نفهمهم فاتجاهلناهم.');
  assert.equal(droppedMessage(10), 'في 10 عناصر مقدرناش نفهمهم فاتجاهلناهم.');
  assert.equal(droppedMessage(11), 'في 11 عنصر مقدرناش نفهمهم فاتجاهلناهم.');
  for (const n of [2, 3, 11]) assert.doesNotMatch(droppedMessage(n), /نفهمه |فاتجاهلناه\./, String(n));
});

test('smart entry: the saved toast keeps its forms', () => {
  assert.equal(savedMessage(1), 'اتسجّلت معاملة واحدة');
  assert.equal(savedMessage(2), 'اتسجّلت معاملتين');
  assert.equal(savedMessage(7), 'اتسجّلت 7 معاملات');
  assert.equal(savedMessage(12), 'اتسجّلت 12 معاملة');
});

test('smart entry: counts follow the digits setting', () => {
  const before = getFormatOptions();
  setFormatOptions({ digits: 'arab' });
  try {
    assert.equal(foundMessage(3), 'لقيت ٣ معاملات، راجعهم قبل الحفظ');
    assert.equal(foundMessage(2), 'لقيت معاملتين، راجعهم قبل الحفظ');
    assert.equal(droppedMessage(12), 'في ١٢ عنصر مقدرناش نفهمهم فاتجاهلناهم.');
    assert.equal(savedMessage(4), 'اتسجّلت ٤ معاملات');
  } finally {
    setFormatOptions({ digits: before.digits });
  }
});
