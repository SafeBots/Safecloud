'use strict';
// Replacement test; original Turn 6 test file is unavailable.
const assert=require('node:assert/strict');
const A=require('../classes/Safecloud/AntiEclipse');const a=new A();
assert.throws(()=>a.incorporateReport('j','d','fail',[]));
assert.equal(a.getReportCount('d'),0);assert.equal(a.getConsensus('d').status,'no_reports');
assert.equal(a.penalizeDissenter('j').penalized,false);assert.equal(a.getPenalty('j'),0);
console.log('PASS unsigned AntiEclipse reports cannot establish penalties');
