// The installer and both build targets use the same static role profile.
// Only the SELECT is embedded. Activation is a separate custody operation.
const {readFileSync}=require('node:fs');
exports.deliveryProfile=function deliveryProfile(){
 const sql=readFileSync(__dirname+'/renewal-delivery-role.review.sql','utf8');
 const parts=sql.split(/-- (?:BEGIN|END) DELIVERY PROFILE\n/);
 const dormant='AND NOT r.rolcanlogin';
 if(parts.length!==3||!parts[1].trimStart().startsWith('SELECT r.oid FROM pg_catalog.pg_roles r')
   ||parts[1].includes(';')||parts[1].split(dormant).length!==2)throw Error('delivery_profile_invalid');
 return JSON.stringify(parts[1].replace(dormant,'AND r.rolcanlogin'));
}
