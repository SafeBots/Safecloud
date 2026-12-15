'use strict';
// Reconstructed from Turn 6's documented fail-closed policy. The obsolete
// unsigned majority interface cannot establish fault evidence or penalties.
class AntiEclipse {
    incorporateReport() { throw Error('Unsigned reports are not verified evidence'); }
    detectInconsistency() { return {consistent:false,dissenting:[],majority:null}; }
    getConsensus() { return {status:'no_reports',reportCount:0,agreeCount:0,dissentCount:0}; }
    penalizeDissenter() { return {penalized:false,amount:0}; }
    getPenalty() { return 0; }
    clearReports() {}
    getReportCount() { return 0; }
}
module.exports=AntiEclipse;
