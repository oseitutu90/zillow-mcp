import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCsvLine, parseZillowCsv, matchRegions, pctChange, lastIndex } from '../src/data.js';

const CSV = [
  'RegionID,SizeRank,RegionName,RegionType,StateName,2024-01-31,2024-02-29,2025-01-31',
  '102001,0,United States,country,,100,,110',
  '394913,1,"New York, NY",msa,NY,200,210,220',
  '395000,300,"Newark, OH",msa,OH,50,51,',
  '394530,20,"Denver, CO",msa,CO,300,305,330',
].join('\n');

test('splitCsvLine handles quoted commas and escaped quotes', () => {
  assert.deepEqual(splitCsvLine('1,"a, b","x""y",'), ['1', 'a, b', 'x"y', '']);
});

test('parseZillowCsv reads dates, regions and blank values as null', () => {
  const ds = parseZillowCsv(CSV);
  assert.deepEqual(ds.dates, ['2024-01-31', '2024-02-29', '2025-01-31']);
  assert.equal(ds.rows.length, 4);
  assert.equal(ds.rows[1].name, 'New York, NY');
  assert.equal(ds.rows[0].state, null);
  assert.deepEqual(ds.rows[0].values, [100, null, 110]);
});

test('matchRegions prefers prefix matches, then bigger regions', () => {
  const { rows } = parseZillowCsv(CSV);
  assert.deepEqual(matchRegions(rows, 'new').map((r) => r.name), ['New York, NY', 'Newark, OH']);
  assert.equal(matchRegions(rows, 'denver')[0].name, 'Denver, CO');
  assert.equal(matchRegions(rows, 'zzz').length, 0);
});

test('pctChange and lastIndex skip trailing blanks', () => {
  assert.equal(lastIndex([1, 2, null]), 1);
  assert.equal(pctChange([100, 110], 1), 10);
  assert.equal(pctChange([100], 12), null);
});
