import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {portalEntry,portalPage} from './portalPage.ts';
import {heldOwnerClient,heldOwnerMarkup} from '../../src/direct-review/heldOwnerPanel.ts';

// Only the static widget and browser dependencies can enter the API image.
// In particular this never imports the issuer, any signer, or a SQL writer.
export async function buildPortal(){
 const dir=fileURLToPath(new URL('.',import.meta.url));
 const entry=portalEntry(await readFile(new URL('./portalClient.ts',import.meta.url),'utf8'),heldOwnerClient);
 const result=await build({absWorkingDir:dir,stdin:{contents:entry,loader:'ts',resolveDir:dir},
  target:'es2022',platform:'browser',format:'iife',bundle:true,write:false,metafile:true,minify:true});
 const modules=Object.keys(result.metafile.inputs);
 if(result.outputFiles.length!==1||!modules.includes('portalTransport.ts')||
    modules.some(p=>p!=='<stdin>'&&p!=='portalTransport.ts'&&!/(^|\/)node_modules\/jose\/dist\//.test(p))||
    Object.values(result.metafile.outputs).some(o=>o.imports.length))throw Error('unexpected_portal_dependency');
 return {html:portalPage(heldOwnerMarkup),script:result.outputFiles[0].text};
}
