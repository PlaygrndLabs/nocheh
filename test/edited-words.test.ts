import assert from 'node:assert/strict';
import test from 'node:test';
import {withEdit} from '../src/stores/edited-words.js';

test('what an edit brought is marked in the words as they are now',()=>{
  const ask='We need a page where a shop can download its yearly totals.';
  assert.equal(withEdit(ask,ask+' The accountant asks for it.'),ask+' {+The accountant asks for it.+}');
  assert.equal(withEdit(ask,'We need a page where a shop can download its yearly totals, please.'),'We need a page where a shop can download its yearly totals{+, please+}.');
  assert.equal(withEdit('Please send the offer to the bookkeeper on Monday','Please send the invoice to the accountant on Monday'),'Please send the {+invoice+} to the {+accountant+} on Monday');
  // A tick stands where it was set, in any script.
  assert.equal(withEdit('Mine this week: login, basket, receipts','Mine this week: login ✅ basket, receipts ✅'),'Mine this week: login {+✅+} basket, receipts {+✅+}');
  assert.equal(withEdit('علی، متن‌ها رو بنویس.','علی، متن‌ها رو بنویس، کوتاه.'),'علی، متن‌ها رو بنویس{+، کوتاه+}.');
  // Words two versions share by chance do not break up what is new, and a text written anew is new as a whole.
  assert.equal(withEdit('Hello','Something else entirely, about the new page'),'{+Something else entirely, about the new page+}');
  assert.equal(withEdit('It is a small shop and it sells mugs','Our customers should always see and choose the colour of their parcel ribbon'),'{+Our customers should always see and choose the colour of their parcel ribbon+}');
  // A picture that got its caption later has nothing but new words. What an edit took out leaves no trace.
  assert.equal(withEdit('','The start page on a phone'),'{+The start page on a phone+}');
  assert.equal(withEdit('We need the countdown, and a bigger logo.','We need the countdown.'),'We need the countdown.');
  assert.equal(withEdit('Same words','Same words'),'Same words');
});
