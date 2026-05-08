import { expect, test } from 'bun:test';
import { toCsv } from './api';

test('toCsv quotes, escapes and blanks NULL', () => {
  expect(toCsv({ columns: ['id', 'note'], rows: [['1', 'a,b'], ['2', 'say "hi"'], ['3', null], ['4', 'two\nlines']], affected: 0 })).toBe(
    '﻿id,note\r\n1,"a,b"\r\n2,"say ""hi"""\r\n3,\r\n4,"two\nlines"\r\n',
  );
});
