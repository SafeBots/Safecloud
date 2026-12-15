'use strict';
// Two independent owners pin the same application package. Only inventory
// can initiate a debit. The wallet exposes no direct end-user debit method.
module.exports=function policies(program,buyer,inventory,wallet,ttl=600) {
    const base={package:program,role:'client',environment:'device',trust:'owner',visibility:'private'};
    return {
        inventory:{...base,type:'inventory',activity:'inventory',grants:{buyer:{key:buyer,methods:['reserve'],read:true}},
            routes:{debit:{kind:'event',from:['reserve'],target:'wallet',method:'debit',key:wallet,package:program,ttl,
                confirm:'confirm',compensate:'release'}}},
        wallet:{...base,type:'wallet',activity:'wallet',grants:{},
            sources:{debit:{activity:'inventory',key:inventory,package:program,from:['reserve'],method:'debit'}}}
    };
};
