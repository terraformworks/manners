import assert from 'node:assert/strict';
import {total} from './total.mjs';
assert.equal(total([]), 0);
assert.equal(total([3, 5]), 8);
assert.equal(total([-1, 1]), 0);
console.log('three sums verified');
