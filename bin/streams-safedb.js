#!/usr/bin/env node
'use strict';
// Offline operator command. Stop every legacy writer before migration.
const path=require('node:path');
const {factory}=require('../classes/Safecloud/Streams/SafeDBStore');
const {schema}=require('../classes/Safecloud/Streams/SecureStore');
const [action,dir]=process.argv.slice(2);
if(!['init','migrate'].includes(action)||!dir||process.argv.length!==4){console.error('Usage: node bin/streams-safedb.js init|migrate APP_DIR');process.exit(2);}
try{const adapter=factory(schema);console.log(JSON.stringify(adapter[action==='init'?'initialize':'migrate'](path.resolve(dir)),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
