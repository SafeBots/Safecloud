'use strict';
(function(){
    const root=document.getElementById('safecloud-files');
    if(!root)return;
    const opts=root.dataset.jet==='current'?{jet:location.origin}:
        {suggestedJet:root.dataset.jet||'https://jet1.safecloud.network'};
    window.SafecloudFiles.mount(root,opts);
})();
