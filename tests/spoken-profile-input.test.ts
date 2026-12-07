import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpokenProfileInput } from '../src/app/spoken-profile-input.js';

test('spoken weekly hours normalize numbers, terminal punctuation and a bounded hours suffix', () => {
  for (const [input, expected] of [
    ['Five.', '5'], ['five hours a week', '5'], ['5', '5'], ['  5.  ', '5'],
    ['one hour per week.', '1'], ['forty hours weekly', '40'], ['twenty-five hours each week', '25'],
    ['thirty nine', '39'], ['40 hours', '40'], ['FIFTEEN HOURS EVERY WEEK!', '15'],
  ]) assert.equal(normalizeSpokenProfileInput(input, 'hours'), expected, input);
});

test('invalid or uncertain weekly hours remain unchanged for existing validation', () => {
  for (const input of ['', 'zero', '0', '41', 'forty one hours', '-5', '5.5', 'five or six hours', 'five to ten hours', 'I work five hours', 'five hours per day', 'twenty zero']) {
    assert.equal(normalizeSpokenProfileInput(input, 'hours'), input, input);
  }
});

test('month-first spoken dates accept explicit numeric and English years', () => {
  for (const [input, expected] of [
    ['March fifteenth twenty twenty seven', '2027-03-15'], ['March 15 2027', '2027-03-15'],
    ['March 15th, 2027.', '2027-03-15'], ['March the fifteenth two thousand and twenty-seven', '2027-03-15'],
    ['January twenty first twenty thirty', '2030-01-21'], ['December thirty-first two thousand twenty seven!', '2027-12-31'],
    ['February 29 2028', '2028-02-29'], ['January first two thousand', '2000-01-01'],
    ['December thirty first nineteen ninety nine', '1999-12-31'], ['May tenth twenty oh seven', '2007-05-10'],
  ]) assert.equal(normalizeSpokenProfileInput(input, 'date'), expected, input);
});

test('day-first spoken dates keep explicit month and year without locale guessing', () => {
  for (const [input, expected] of [
    ['fifteenth of March 2027', '2027-03-15'], ['the fifteenth of March twenty twenty seven', '2027-03-15'],
    ['15 March 2027', '2027-03-15'], ['twenty-second September two thousand twenty eight', '2028-09-22'],
    ['31st December 2027.', '2027-12-31'],
  ]) assert.equal(normalizeSpokenProfileInput(input, 'date'), expected, input);
});

test('ISO date-only values remain valid across leap years and early years', () => {
  for (const input of ['2027-03-15', '2028-02-29', '2000-02-29', '0001-01-01']) {
    assert.equal(normalizeSpokenProfileInput(input, 'date'), input);
  }
  assert.equal(normalizeSpokenProfileInput(' 2027-03-15. ', 'date'), '2027-03-15');
});

test('missing years, relative dates and ambiguous numeric dates are never inferred', () => {
  for (const input of ['March fifteenth', 'March 15', 'fifteenth of March', 'March fifteenth twenty seven', '03/04/2027', '15/03/27', 'next March fifteenth', 'tomorrow', 'March 15 next year', 'March 15 27', 'March 15 2027 or 2028']) {
    assert.equal(normalizeSpokenProfileInput(input, 'date'), input, input);
  }
});

test('invalid calendar dates and malformed ordinals are never rolled into another month', () => {
  for (const input of ['February 29 2027', 'April 31 2027', 'February thirtieth twenty twenty seven', 'March thirty second 2027', 'March 0 2027', 'March 1th 2027', 'March 11st 2027', '1900-02-29', '2027-02-30', '0000-01-01']) {
    assert.equal(normalizeSpokenProfileInput(input, 'date'), input, input);
  }
});

test('unrecognized names, roles and sentences are not rewritten as profile values', () => {
  for (const input of ['Senior engineer', 'March Rose', 'My name is Five.', 'I want to interview on March 15 2027']) {
    assert.equal(normalizeSpokenProfileInput(input, 'date'), input);
    assert.equal(normalizeSpokenProfileInput(input, 'hours'), input);
  }
});
