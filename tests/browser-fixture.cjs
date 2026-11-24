/* Serve fixture assets inside Playwright; no network or account is needed. */
const fs=require('node:fs'),path=require('node:path');
exports.routeBuild=async(page,root)=>{
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const file=path.resolve(root,'.'+url.pathname.replace(/\/$/,'/index.html'));
    if(!file.startsWith(root+path.sep))return route.abort();
    const contentType=file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':'application/octet-stream';
    if(file.endsWith('config.js'))return route.fulfill({contentType,body:'window.FT_CONFIG={};'});
    try{return route.fulfill({contentType,body:fs.readFileSync(file)});}catch{return route.fulfill({status:404,body:'Not found'});}
  });
};
