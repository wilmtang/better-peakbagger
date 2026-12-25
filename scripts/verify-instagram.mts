// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
/// <reference types="chrome" />
import assert from 'node:assert/strict';
import { readFile, mkdir, cp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer as httpsServer } from 'node:https';
import { createServer as httpServer, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { SUMMIT_CLOUD_OFF, writeVerificationInstallation, projectRoot, createFixtureCertificate, waitForCondition as untypedWaitForCondition } from './browser-verification-fixtures.mts';
import { createResourceStack, listenServer, closeServer } from './resource-stack.mts';
import { prepareFirefoxSource } from './run-firefox.mts';
import { quitFirefoxDriver, stopOwnedFirefoxProcesses } from './firefox-verifier-processes.mts';
import { setFirefoxContentViewport } from './firefox-content-viewport.mts';
import { readSettingsFragmentLanding, settingsFragmentLanded } from './settings-fragment-verification.mts';
import { canonicalInstagramUrl } from '../src/reports/instagram-url.ts';
import { verifyReportImageHelp } from './verify-report-image-help.mts';
import { createVerificationRoot } from './verification-launch.mts';
import type { Driver as FirefoxDriver } from 'selenium-webdriver/firefox.js';

const waitForCondition = untypedWaitForCondition as unknown as <T>(read: () => T | Promise<T>, options: { description: string; timeoutMs?: number; isReady?: (value: T) => unknown }) => Promise<T>;
// Browser-neutral page access: Playwright evaluates the function, WebDriver its source.
type PageFn = <T>(fn: (arg: never) => T, arg?: unknown) => Promise<Awaited<T>>;
type Box = { x: number; y: number; width: number; height: number };
interface PlayerVideo { ready: number; width: number; time: number; frames: number }
interface PlayerState { title: string; text: string; captionLength: number; captionBottom: number | undefined; viewportHeight: number;
    parentBlocked?: string; topBlocked?: string; navigationBlocked?: string; playerError?: string; extensionApi?: string;
    theme: string | null; background: string; next: boolean; mediaFilters: string[]; images: number; videos: PlayerVideo[];
    carousel: { slides: number; index: number } }
interface CardGeometry { button: Box; card: Box; others: Box[]; heading: Box; following: Box; scroll: number }
type HeldResponse = ServerResponse & { bpbCaptioned?: boolean };

const POST='https://www.instagram.com/p/fA9uwTtkSN/';
// Public sample linked by its author: https://www.nps.gov/media/video/view.htm?id=0C5D889A-6097-4041-B8A2-E9CFE6C0E554
const REEL='https://www.instagram.com/reel/C8W_bpOJMGK/';
// Mixed photo/video carousel from the reported saved ascent (aid=2019756).
const CAROUSEL='https://www.instagram.com/p/Cis30nUPJSJ/';
const OTHER='https://www.instagram.com/reel/Fixture_Reel/';
const CARD='.bpb-instagram';
const ACTION=`${CARD} .bpb-instagram-action`;
const rect=(node: Element)=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
function readPlayer(): PlayerState {
    const visible=(node: Element)=>{const r=node.getBoundingClientRect();return r.width>150&&r.height>150&&r.right>1&&r.x<window.innerWidth-1;};
    const items=[...document.querySelectorAll('ul>li')];
    return {title:document.title,text:document.body.innerText.slice(0,200),
        captionLength:document.querySelector('.Caption')?.textContent?.trim().length||0,
        captionBottom:document.querySelector('.Caption')?.getBoundingClientRect().bottom,viewportHeight:window.innerHeight,
        parentBlocked:document.body.dataset.parentBlocked,topBlocked:document.body.dataset.topBlocked,
        navigationBlocked:document.body.dataset.navigationBlocked,
        playerError:document.body.dataset.playerError,extensionApi:document.body.dataset.extensionApi,
        theme:document.documentElement.dataset.bpbInstagramTheme||null,background:getComputedStyle(document.body).backgroundColor,
        next:!!document.querySelector('[aria-label="Next"]')?.getClientRects().length,
        mediaFilters:[...document.querySelectorAll('img,video')].filter(visible).map(node=>getComputedStyle(node).filter),
        images:[...document.images].filter(i=>visible(i)&&i.naturalWidth>0).length,
        videos:[...document.querySelectorAll('video')].filter(visible).map(v=>({ready:v.readyState,width:v.videoWidth,
            time:v.currentTime,frames:v.getVideoPlaybackQuality?.().totalVideoFrames||0})),
        carousel:{slides:items.length,index:items.findIndex(i=>Math.abs(i.getBoundingClientRect().x)<=1)}};
}
function stable(before: CardGeometry,after: CardGeometry,{expanded=false}={}) {
    for(const key of ['button','heading','card'] as const)for(const axis of ['x','y','width',...(key==='card'&&expanded?[]:['height'])] as (keyof Box)[])
        assert(Math.abs(before[key][axis]-after[key][axis])<=1,`${key}.${axis} shifted: ${JSON.stringify({before,after})}`);
    if(!expanded)assert(Math.abs(before.following.y-after.following.y)<=1,`following prose moved: ${JSON.stringify({before,after})}`);
    assert(Math.abs(before.scroll-after.scroll)<=1,'reading position moved');
}

export async function verifyInstagram(kind: string,{live=false,screenshots,display=false}: { live?: boolean; screenshots?: string; display?: boolean }={}) {
    assert(['chrome','firefox'].includes(kind),'Choose chrome or firefox');
    const livePosts=[POST,REEL,CAROUSEL];
    if(live&&process.env.BPB_INSTAGRAM_LIVE_POST){const url=canonicalInstagramUrl(process.env.BPB_INSTAGRAM_LIVE_POST);assert(url,'Invalid live post URL');livePosts.push(url);}
    const resources=createResourceStack();
    try {
        const root=await createVerificationRoot(resources,'bpb-instagram-','Instagram files');
        let source=path.join(projectRoot,'dist');
        if(display){
            // An isolated fixture grants the OPTIONAL host up front. This
            // proves packaged injection, not the native permission prompt.
            source=path.join(root,'display-source');await cp(path.join(projectRoot,'dist'),source,{recursive:true});
            const file=path.join(source,'manifest.json'),manifest=JSON.parse(await readFile(file,'utf8'));
            manifest.host_permissions.push('https://www.instagram.com/*');
            manifest.optional_host_permissions=manifest.optional_host_permissions.filter((value: string)=>value!=='https://www.instagram.com/*');
            await writeFile(file,JSON.stringify(manifest));
            if(!live){
                // Protocol drivers cannot reliably dereference a remote child
                // WindowProxy in Firefox's privileged extension frame. This
                // disposable fixture-only hook lets the packaged parent send
                // restoration configurations from its own realm. No production
                // bundle/permission is changed and no provider content is read.
                const wrapper=path.join(source,'reports/instagram-frame.js');
                await writeFile(wrapper,(await readFile(wrapper,'utf8'))+`;
                    new MutationObserver(()=>{
                        const root=document.documentElement,raw=root.getAttribute('data-bpb-verification-display');
                        if(!raw)return;root.removeAttribute('data-bpb-verification-display');
                        document.getElementById('post').contentWindow.postMessage(JSON.parse(raw),'https://www.instagram.com');
                    }).observe(document.documentElement,{attributes:true,attributeFilter:['data-bpb-verification-display']});
                `);
                const options=path.join(source,'options/options.js');
                await writeFile(options,(await readFile(options,'utf8'))+`;
                    {const root=document.documentElement,api=globalThis.browser||globalThis.chrome;let state;
                    const publish=()=>root.setAttribute('data-bpb-permission-state',JSON.stringify({requests:state?.requests||0,ready:!!state}));
                    new MutationObserver(()=>{
                        const raw=root.getAttribute('data-bpb-permission-command');if(!raw)return;
                        root.removeAttribute('data-bpb-permission-command');const command=JSON.parse(raw),input=document.getElementById('instagram-display-fixes');
                        if(command.type==='setup'){
                            state={original:{contains:api.permissions.contains,request:api.permissions.request,remove:api.permissions.remove},checked:input.checked,allowed:false,requests:0};
                            api.permissions.contains=async()=>state.allowed;
                            const pending=enable=>{state.requests++;publish();return new Promise(resolve=>{state.release=result=>{if(result)state.allowed=enable;resolve(result);};});};
                            api.permissions.request=()=>pending(true);api.permissions.remove=()=>pending(false);input.checked=false;input.focus({preventScroll:true});publish();
                        }else if(command.type==='settle')state.release(command.result);
                        else if(command.type==='restore'){Object.assign(api.permissions,state.original);input.checked=state.checked;state=null;publish();}
                    }).observe(root,{attributes:true,attributeFilter:['data-bpb-permission-command']});}
                `);
            }
        }
        const certificate=await createFixtureCertificate({directory:root as never});
        assert.ok(certificate);
        let saved=await readFile(path.join(projectRoot,'test/fixtures/pages/ascent-ignored-report.html'),'utf8');
        saved=saved.replace(/<figure>[\s\S]*?<\/iframe>/,'')
            // Faithful native report shape: abbreviated hostname labels and
            // <br> separators, plus the same post in the external-report field.
            .replace('<a href="https://example.com/report">External report</a>',`<a href="${POST}?igshid=fixture">instagram.com</a>`)
            .replace('Synthetic report text',`Before the post.<br><br><a href="${POST}?igshid=fixture">www.instagram.com</a><br><br>After the post.<br><br><a href="${OTHER}">instagram.com</a><br><br>Following report text`)
            .replace('</main>','<div id="following" style="clear:both">Following native content</div></main>');
        const edit=await readFile(path.join(projectRoot,'test/fixtures/pages/climber-ascentedit.html'),'utf8');
        const video=await readFile(path.join(projectRoot,'store-assets/showcase-activity-capture.mp4'));
        let held=true,requests=0,connects=0,videoLoads=0,formSubmissions=0,profileForms=0,peakbaggerEscapes=0;const profileOpeners: string[]=[];const waiting=new Set<HeldResponse>(),sockets=new Set<Socket>();
        const provider=(response: HeldResponse)=>{
            response.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});
            response.end('<html><head><meta name="viewport" content="width=device-width"><style>body{font:16px system-ui;margin:0;background:white;color:#1c1e21}.Embed{overflow:hidden}.Embed ul{display:flex;list-style:none;margin:0;padding:0;transition:none}.Embed li{flex:0 0 100%;min-width:0;height:260px}.Header,.Caption{padding:8px}.Embed video{width:400px;max-width:100%}</style></head><body><div class="Embed"><h2 class="Header">Fixture Instagram post <a id="fixture-profile" href="https://www.instagram.com/fixture-profile" target="_blank">View profile</a> <a id="fixture-profile-opener" href="https://www.instagram.com/fixture-profile" target="_blank" rel="opener">View more</a></h2><p>Provider content</p>'
                +(response.bpbCaptioned?'<p class="Caption">An author caption, included by the provider after loading.</p>':'')
                +'<ul><li>Photo slot</li><li><div id="fixture-player"></div></li></ul><button aria-label="Go back">Previous</button><button aria-label="Next">Next slide</button></div>'
                +'<script>try{parent.document.body;document.body.dataset.parentBlocked="no"}catch{document.body.dataset.parentBlocked="yes"}'
                +'try{top.document.cookie;document.body.dataset.topBlocked="no"}catch{document.body.dataset.topBlocked="yes"}'
                +'document.body.dataset.extensionApi=typeof chrome!=="undefined"&&!!chrome.runtime?"yes":"no";'
                +'let index=0;const list=document.querySelector("ul"),next=document.querySelector("[aria-label=Next]"),back=document.querySelector("[aria-label=\\"Go back\\"]");'
                +'const move=()=>{list.style.transform=`translateX(${-index*innerWidth}px)`;next.hidden=index>=1;back.hidden=index<=0;};move();back.onclick=()=>{index--;move()};'
                +'document.querySelector("[aria-label=Next]").onclick=async()=>{index++;move();'
                +'try{top.location.href="https://www.peakbagger.com/escape";document.body.dataset.navigationBlocked="no"}catch{document.body.dataset.navigationBlocked="yes"}'
                +'const form=document.createElement("form");form.action="https://www.instagram.com/fixture-form";document.body.append(form);form.requestSubmit();'
                +'try{const response=await fetch("https://www.instagram.com/fixture-video-source");if(!response.ok)throw Error("video loader");'
                +'const video=document.createElement("video");video.src=(await response.json()).src;video.muted=true;video.controls=true;video.loop=true;video.style.width="400px";video.style.maxWidth="100%";'
                +'document.getElementById("fixture-player").replaceChildren(video);await video.play();}catch(error){document.body.dataset.playerError=error.message}};'
                +'parent.postMessage(JSON.stringify({type:"MEASURE",details:{height:620}}),"*")</script></body></html>');
        };
        const server=httpsServer(certificate,(request,fixtureResponse)=>{
            const response=fixtureResponse as HeldResponse;
            const url=request.url!;
            const send=(body: string)=>{response.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});response.end(body);};
            if(request.headers.host?.startsWith('www.instagram.com')){
                // No CORS allow header: an opaque/null-origin video loader must
                // fail here, as Instagram's real lazy-player endpoint does.
                if(url==='/fixture-video-source'){videoLoads++;response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({src:'https://www.instagram.com/fixture-video.mp4'}));return;}
                if(url==='/fixture-video.mp4'){response.writeHead(200,{'content-type':'video/mp4'});response.end(video);return;}
                if(url.startsWith('/fixture-form')){formSubmissions++;response.writeHead(204);response.end();return;}
                // A provider link's new tab. Its form submits only if the tab
                // escaped the provider sandbox (Instagram login, comments). With
                // an opener it also tries to navigate the Peakbagger tab away.
                if(url==='/fixture-profile')return send('<html><body><p>Fixture profile</p><form action="https://www.instagram.com/fixture-profile-form"><input type="hidden" name="opener"></form><script>'
                    +'const form=document.forms[0];form.elements.opener.value=window.opener?"yes":"no";'
                    +`if(window.opener){try{window.opener.top.location.href="${origin}/escape?target=top"}catch{}try{window.opener.parent.location.href="${origin}/escape?target=wrapper"}catch{}}form.requestSubmit();</script></body></html>`);
                if(url.startsWith('/fixture-profile-form')){profileForms++;profileOpeners.push(new URL(url,'https://www.instagram.com').searchParams.get('opener')||'');response.writeHead(204);response.end();return;}
                response.bpbCaptioned=url.split('?')[0].endsWith('/embed/captioned/');
                requests++;if(held){waiting.add(response);response.on('close',()=>waiting.delete(response));}else provider(response);return;
            }
            if(url.startsWith('/climber/ascentedit.aspx'))return send(edit);
            if(url.startsWith('/climber/ascent.aspx')){
                const index=Number(new URL(url,'https://www.peakbagger.com').searchParams.get('sample')||0);
                return send(saved.replaceAll(POST,livePosts[index]||POST));
            }
            if(url.startsWith('/other'))return send('<html><body>Other page</body></html>');
            if(url.startsWith('/escape'))peakbaggerEscapes++;
            response.writeHead(404);response.end();
        });
        resources.defer('Instagram fixture',()=>closeServer(server));await listenServer(server,0,'127.0.0.1');
        const proxy=httpServer((request,response)=>{response.writeHead(403);response.end();});
        proxy.on('connect',(request,socket,head)=>{
            socket.on('error',()=>{});
            const destination=new URL('https://'+request.url!);
            const allowed=destination.port===''&&(destination.hostname==='www.instagram.com'||live&&/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(destination.hostname));
            if(!allowed){socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
            connects++;sockets.add(socket as Socket);socket.on('close',()=>sockets.delete(socket as Socket));
            const remote=live?connect(443,destination.hostname):connect((server.address() as AddressInfo).port,'127.0.0.1');
            sockets.add(remote);remote.on('close',()=>sockets.delete(remote));remote.on('error',()=>socket.destroy());socket.on('error',()=>remote.destroy());
            remote.on('connect',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);remote.pipe(socket);socket.pipe(remote);});
        });
        resources.defer('Instagram proxy',async()=>{for(const socket of sockets)socket.destroy();await closeServer(proxy);});
        await listenServer(proxy,0,'127.0.0.1');
        const origin=`https://www.peakbagger.com:${(server.address() as AddressInfo).port}`;
        const proxyPort=(proxy.address() as AddressInfo).port, proxyUrl=`http://127.0.0.1:${proxyPort}`;
        let evaluate: PageFn,control: PageFn,navigate: (url: string) => Promise<unknown>,click: (selector: string) => Promise<unknown>,key: (value: string) => Promise<unknown>,
            type: (selector: string, text: string) => Promise<unknown>,back: () => Promise<unknown>,viewport: (size: { width: number; height: number }) => Promise<unknown>,
            screenshot: (file: string) => Promise<unknown>,optionsShot: (width: number, file?: string | false) => Promise<{ width: number; height: number }>,
            optionKey: () => Promise<unknown>,version: string,player: () => Promise<PlayerState>,play: () => Promise<unknown>,
            hover: (selector: string) => Promise<unknown>,press: (value: string) => Promise<unknown>,nextSlide: (force?: boolean) => Promise<unknown>,
            previousSlide: () => Promise<unknown>,providerEvaluate: PageFn,displayConfig: (data: object) => Promise<unknown>,
            openProviderLink: (selector: string) => Promise<unknown>;
        if(kind==='chrome') {
            // Loaded here so the Firefox path does not need Playwright installed.
            const {launchVerificationChrome,PEAKBAGGER_HOST_RULE}=await import('./verification-launch.mts');
            const context=await launchVerificationChrome(resources,'Instagram Chrome',path.join(root,'profile'),{viewport:{width:1000,height:900},
                proxy:{server:proxyUrl,bypass:'www.peakbagger.com,127.0.0.1,localhost'},
                trustArgs:certificate.chromeTrustArgs,extension:source,hosts:[PEAKBAGGER_HOST_RULE]});
            const registry=await context.newPage();await registry.goto('chrome://extensions-internals/');
            const extension=await registry.waitForFunction(()=>{try{return JSON.parse(document.body.innerText).find((x: {name: string; id: string})=>x.name==='Better Peakbagger');}catch{return false;}}).then(h=>h.jsonValue());
            const options=await context.newPage();await options.goto(`chrome-extension://${extension.id}/options/options.html`);
            const page=await context.newPage();
            evaluate=(fn,arg)=>page.evaluate(fn as (value: unknown) => never,arg);control=(fn,arg)=>options.evaluate(fn as (value: unknown) => never,arg);navigate=url=>page.goto(url);
            click=selector=>page.locator(selector).first().click();key=async value=>{await page.locator(ACTION).first().focus();await page.keyboard.press(value);};
            hover=selector=>page.locator(selector).first().hover();press=value=>page.keyboard.press(value);
            type=async(selector,text)=>{await page.locator(selector).click();await page.keyboard.press('End');await page.keyboard.type(text);};back=()=>page.goBack();
            viewport=size=>page.setViewportSize(size);screenshot=file=>page.screenshot({path:file,fullPage:false});version=context.browser()!.version();
            optionsShot=async(width,file)=>{
                await options.setViewportSize({width,height:900});await options.goto(options.url().split('#')[0]+'#capture-view');await options.reload();
                await waitForCondition(()=>options.evaluate(readSettingsFragmentLanding),{description:'Trip report viewing settings landing',isReady:value=>settingsFragmentLanded(value,'#capture-view')});
                await options.evaluate(()=>document.getElementById('load-instagram-automatically')!.closest('.row')!.scrollIntoView({block:'center',behavior:'instant'}));
                if(file)await options.screenshot({path:file});return {width,height:900};};
            optionKey=async()=>{await options.locator('#instagram-display-fixes').focus();await options.keyboard.press('Space');};
            providerEvaluate=async(fn,arg)=>{const outer=page.frames().find(f=>f.url().includes('/reports/instagram.html'));return outer?.childFrames()[0]?.evaluate(fn as (value: unknown) => never,arg) as never;};
            player=()=>providerEvaluate(readPlayer) as Promise<PlayerState>;
            displayConfig=data=>page.frames().find(f=>f.url().includes('/reports/instagram.html'))!.evaluate(next=>document.documentElement.setAttribute('data-bpb-verification-display',JSON.stringify(next)),data);
            previousSlide=async()=>{const inner=page.frames().find(f=>f.url().includes('/reports/instagram.html'))!.childFrames()[0];await inner.locator('[aria-label="Go back"]').click();};
            openProviderLink=async selector=>{const inner=page.frames().find(f=>f.url().includes('/reports/instagram.html'))!.childFrames()[0];
                const before=profileForms,opened=context.waitForEvent('page');opened.catch(()=>{});await inner.locator(selector).click();const popup=await opened;
                try{await waitForCondition(()=>profileForms,{description:`${selector} opened an unsandboxed tab`,isReady:count=>count>before});}finally{await popup.close();await page.bringToFront();}};
            nextSlide=async(force=false)=>{const inner=page.frames().find(f=>f.url().includes('/reports/instagram.html'))!.childFrames()[0];
                if(force)await inner.evaluate(()=>document.querySelector<HTMLElement>('[aria-label="Next"]')?.click());else await inner.locator('[aria-label="Next"]').click();};
            play=async()=>{const inner=page.frames().find(f=>f.url().includes('/reports/instagram.html'))!.childFrames()[0];
                await inner.locator('video').evaluate(media=>{(media as HTMLVideoElement).muted=true;});
                await inner.locator('[aria-label="Control"]').click();};
        } else {
            const {Builder,By,Key}=await import('selenium-webdriver');const firefox=(await import('selenium-webdriver/firefox.js')).default;
            const prepared=await prepareFirefoxSource({temporaryRoot:root,distDir:source});resources.defer('Instagram Firefox source',()=>prepared.cleanup());resources.defer('Instagram Firefox processes',()=>stopOwnedFirefoxProcesses(root));
            const profile=path.join(root,'profile');await mkdir(profile);
            const options=new firefox.Options().addArguments('-headless', '-no-remote').setProfile(profile)
                .setPreference('network.dns.localDomains','www.peakbagger.com').setPreference('network.proxy.type',1)
                .setPreference('network.proxy.ssl','127.0.0.1').setPreference('network.proxy.ssl_port',proxyPort)
                .setPreference('network.proxy.no_proxies_on','www.peakbagger.com,127.0.0.1,localhost');
            options.enableBidi();options.setAcceptInsecureCerts(true);
            if(process.env.FIREFOX_BIN)options.setBinary(process.env.FIREFOX_BIN);
            assertFirefoxLaunchAllowed();
            const driver=await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access',`--profile-root=${root}`)).build() as FirefoxDriver;
            resources.defer('Instagram Firefox driver',()=>quitFirefoxDriver(driver,root));const addon=await driver.installAddon(prepared.sourceDir,true);
            await driver.setContext(firefox.Context.CHROME);
            const optionsUrl=await driver.executeScript<string>('return WebExtensionPolicy.getByID(arguments[0]).getURL("options/options.html");',addon);
            await driver.setContext(firefox.Context.CONTENT);await driver.get(optionsUrl);
            const optionsHandle=await driver.getWindowHandle();await driver.switchTo().newWindow('tab');const readerHandle=await driver.getWindowHandle();
            evaluate=(fn,arg)=>driver.executeScript(`return (${fn})(arguments[0]);`,arg??null) as Promise<never>;
            control=async(fn,arg)=>{await driver.switchTo().window(optionsHandle);try{return await (driver.executeScript(`return (${fn})(arguments[0]);`,arg??null) as Promise<never>);}finally{await driver.switchTo().window(readerHandle);}};
            navigate=url=>driver.get(url);click=selector=>driver.findElement(By.css(selector)).click();key=async value=>{const el=await driver.findElement(By.css(ACTION));await driver.executeScript('arguments[0].focus()',el);await el.sendKeys(value==='Enter'?Key.ENTER:Key.SPACE);};
            hover=async selector=>driver.actions({async:true}).move({origin:await driver.findElement(By.css(selector))}).perform();
            press=value=>driver.actions({async:true}).sendKeys(({Tab:Key.TAB,Escape:Key.ESCAPE,Enter:Key.ENTER,Space:Key.SPACE} as Record<string, string>)[value]).perform();
            type=async(selector,text)=>{const el=await driver.findElement(By.css(selector));await el.click();await el.sendKeys(Key.END,text);};back=()=>driver.navigate().back();
            viewport=size=>setFirefoxContentViewport(driver,size);screenshot=async file=>{await writeFile(file,await driver.takeScreenshot(),'base64');};version=(await driver.getCapabilities()).getBrowserVersion() as string;
            optionsShot=async(width,file)=>{await driver.switchTo().window(optionsHandle);try{
                // Firefox BiDi cannot override privileged extension viewports.
                // Resize the hidden window and report its actual content size.
                await driver.manage().window().setRect({width,height:985});
                await driver.get(optionsUrl+'#capture-view');await driver.navigate().refresh();
                await waitForCondition(()=>driver.executeScript(`return (${readSettingsFragmentLanding})();`),{description:'Trip report viewing settings landing',isReady:value=>settingsFragmentLanded(value,'#capture-view')});
                const actual=await driver.executeScript<{ width: number; height: number }>('return {width:innerWidth,height:innerHeight}');
                await driver.executeScript('document.getElementById("load-instagram-automatically").closest(".row").scrollIntoView({block:"center",behavior:"instant"})');
                if(file)await screenshot(file.replace(`-${width}.png`,`-${actual.width}.png`));return actual;
            }finally{await driver.switchTo().window(readerHandle);}};
            optionKey=async()=>{await driver.switchTo().window(optionsHandle);try{await driver.findElement(By.id('instagram-display-fixes')).sendKeys(Key.SPACE);}finally{await driver.switchTo().window(readerHandle);}};
            providerEvaluate=async(fn,arg)=>{try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));await driver.switchTo().frame(await driver.findElement(By.id('post')));
                return await (evaluate(fn,arg) as Promise<never>);
            }finally{await driver.switchTo().defaultContent();}};
            player=()=>providerEvaluate(readPlayer) as Promise<PlayerState>;
            displayConfig=async data=>{try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));
                await driver.executeScript('document.documentElement.setAttribute("data-bpb-verification-display",arguments[0]);',JSON.stringify(data));
            }finally{await driver.switchTo().defaultContent();}};
            previousSlide=async()=>{try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));await driver.switchTo().frame(await driver.findElement(By.id('post')));
                await driver.findElement(By.css('[aria-label="Go back"]')).click();}finally{await driver.switchTo().defaultContent();}};
            openProviderLink=async selector=>{const before=profileForms,handles=await driver.getAllWindowHandles();
                try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));await driver.switchTo().frame(await driver.findElement(By.id('post')));
                    await driver.findElement(By.css(selector)).click();}finally{await driver.switchTo().defaultContent();}
                const opened=await waitForCondition(()=>driver.getAllWindowHandles(),{description:`${selector} new tab`,isReady:list=>list.length>handles.length});
                try{await waitForCondition(()=>profileForms,{description:`${selector} opened an unsandboxed tab`,isReady:count=>count>before});}finally{await driver.switchTo().window(opened.find(handle=>!handles.includes(handle))!);await driver.close();await driver.switchTo().window(readerHandle);}};
            nextSlide=async(force=false)=>{try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));await driver.switchTo().frame(await driver.findElement(By.id('post')));
                if(force)await evaluate(()=>document.querySelector<HTMLElement>('[aria-label="Next"]')?.click());else await driver.findElement(By.css('[aria-label="Next"]')).click();}finally{await driver.switchTo().defaultContent();}};
            play=async()=>{try{await driver.switchTo().frame(await driver.findElement(By.css('.bpb-instagram-frame')));await driver.switchTo().frame(await driver.findElement(By.id('post')));
                await evaluate(()=>{document.querySelector('video')!.muted=true;});await driver.findElement(By.css('[aria-label="Control"]')).click();
            }finally{await driver.switchTo().defaultContent();}};
        }
        const patch=(update: object)=>control(async (next: object)=>{const response=await ((globalThis as { browser?: typeof chrome }).browser||globalThis.chrome).runtime.sendMessage({type:'SETTINGS_PATCH',patch:next});if(!response?.ok)throw new Error('settings patch');return response.settings;},update);
        const state=()=>evaluate(()=>({count:document.querySelectorAll('.bpb-instagram').length,state:document.querySelector<HTMLElement>('.bpb-instagram')?.dataset.state,
            frames:document.querySelectorAll('.bpb-instagram-frame').length,focus:document.activeElement?.classList.contains('bpb-instagram-action'),
            theme:document.documentElement.dataset.bpbTheme,overflow:document.documentElement.scrollWidth>window.innerWidth}));
        const waitState=(wanted: string)=>waitForCondition(state,{description:`Instagram ${wanted}`,isReady:s=>s.state===wanted,timeoutMs:15_000});
        const geometry=()=>evaluate(Function(`return (()=>{const rect=${rect};return {button:rect(document.querySelector('${ACTION}')),card:rect(document.querySelector('${CARD}')),others:[...document.querySelectorAll('${CARD},#Gmap,#bpb-ascent-summary-column,#bpb-ascent-report-column')].map(rect),heading:rect(document.querySelector('main>h1')),following:rect(document.getElementById('following')),scroll:window.scrollY}})()`) as () => CardGeometry);
        await viewport({width:1000,height:900});
        await control(writeVerificationInstallation,{installation:SUMMIT_CLOUD_OFF,settle:true});
        await patch({loadInstagramAutomatically:false,enableReportEditor:true,addReportCredit:false,reportEditorMode:'rich',showWeather:false,showSunMoon:false,showSnotel:false});
        if(live) {
            for(const [index,url]of livePosts.entries()){
                const count=connects;await navigate(`${origin}/climber/ascent.aspx?aid=7654321&sample=${index}`);await waitState('idle');assert.equal(connects,count,'provider contacted before activation');
                await click(ACTION);await waitState('loaded');
                const content=await waitForCondition(player,{description:'live public Instagram media and caption',timeoutMs:30_000,
                    isReady:s=>s?.captionLength>0&&(index===1?s.videos.length>0:s.images>0)});
                assert(content.text.length>0);console.log(JSON.stringify({kind,version,hidden:true,viewport:'1000x900',live:true,post:url,content}));
                if(index===1){await play();const playback=await waitForCondition(player,{description:'public Reel playback',timeoutMs:25_000,isReady:s=>s?.videos.some(v=>v.width>0&&v.ready>=2&&v.time>0)});
                    console.log(JSON.stringify({kind,playback:playback.videos}));}
                if(url===CAROUSEL){
                    const initial=await waitForCondition(player,{description:'mixed carousel controls',timeoutMs:20_000,isReady:s=>s?.carousel.slides===10&&s.carousel.index===0});
                    for(let step=1;step<initial.carousel.slides;step++){
                        await waitForCondition(player,{description:`carousel Next for slide ${step+1}`,isReady:s=>s?.next});
                        await nextSlide();await waitForCondition(player,{description:`carousel slide ${step+1}`,isReady:s=>s?.carousel.index===step});
                    }
                    await waitForCondition(player,{description:'carousel video player',timeoutMs:20_000,isReady:s=>s?.videos.length>0});
                    await play();const playback=await waitForCondition(player,{description:'mixed carousel video playback',timeoutMs:25_000,
                        isReady:s=>s?.videos.some(v=>v.width>0&&v.ready>=2&&v.time>0.25&&v.frames>=2)});
                    console.log(JSON.stringify({kind,carouselSlides:initial.carousel.slides,playback:playback.videos}));
                    // The native pager must stop correctly without optional
                    // site access: the theme helper never edits navigation.
                    await waitForCondition(player,{description:'native terminal carousel control absent',isReady:s=>s?.carousel.index===9&&!s.next});
                    await previousSlide();await waitForCondition(player,{description:'previous real media slot',isReady:s=>s?.carousel.index===8&&s.next});
                    await nextSlide();await waitForCondition(player,{description:'native final media slot retained',isReady:s=>s?.carousel.index===9&&!s.next});
                    if(display){
                        await nextSlide(true);
                        const terminal=await player();assert.equal(terminal.carousel.index,9,'Next advanced outside the ten real media slots');
                        await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-frame')!.dataset.verification='theme-retained');
                        const beforeTheme=await geometry();
                        for(const theme of ['dark','light']){
                            await patch({theme});const themed=await waitForCondition(player,{description:`native embed ${theme} theme`,
                                isReady:s=>s?.theme===theme&&s.background===(theme==='dark'?'rgb(32, 34, 36)':'rgb(255, 255, 255)')});
                            assert.equal(themed.carousel.index,9);assert(themed.mediaFilters.every(value=>value==='none'),'theme recolored media');
                            assert(await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-frame')!.dataset.verification==='theme-retained'),'theme reloaded the player');
                            assert(!themed.next);stable(beforeTheme,await geometry());
                            if(screenshots){await screenshot(path.join(screenshots,`instagram-${kind}-live-carousel-${theme}.png`));
                                await evaluate(()=>window.scrollTo(0,600));await screenshot(path.join(screenshots,`instagram-${kind}-live-carousel-${theme}-footer.png`));
                                await evaluate(scroll=>window.scrollTo(0,scroll),beforeTheme.scroll);}
                        }
                        console.log(JSON.stringify({kind,display:true,terminalIndex:9,themeRetained:true,mediaFilters:'none',permissionFixture:'pregranted'}));
                    }
                }
                if(index!==1)assert(content.captionBottom!<=content.viewportHeight+1,'the caption should fit the completed post viewport');
                if(screenshots)await screenshot(path.join(screenshots,`instagram-${kind}-live-${index===0?'post':index===1?'reel':url===CAROUSEL?'carousel':'extra'}.png`));
            }
        } else {
            let cases=0;
            for(const width of [1000,375])for(const theme of ['light','dark'])for(const enlarged of [false,true]) {
                held=true;const startRequests=requests,startConnects=connects;
                await viewport({width,height:900});await patch({theme,loadInstagramAutomatically:false});
                await navigate(`${origin}/climber/ascent.aspx?aid=7654321&case=${cases}`);await waitState('idle');
                assert.equal((await state()).count,2,'native hostname links should produce two standalone post cards without embedding the external-report field');
                if(enlarged)await evaluate(()=>{const s=document.createElement('style');s.textContent='.bpb-instagram-title,.bpb-instagram-action,.bpb-instagram-link,.bpb-instagram-status{font-size:26px!important}';document.head.append(s);});
                await evaluate(()=>{document.querySelector<HTMLElement>('.bpb-instagram-action')!.scrollIntoView({block:'center'});});
                assert.equal(requests,startRequests);assert.equal(connects,startConnects);
                await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-action')!.click());assert.equal((await state()).state,'idle','synthetic activation accepted');
                const before=await geometry();
                if(!enlarged)assert(before.card.height<=80,`blocked post should be a compact inline row, got ${before.card.height}px`);
                const shot=(label: string)=>screenshots&&screenshot(path.join(screenshots,`instagram-${kind}-${width}-${theme}-${enlarged?'large':'normal'}-${label}.png`));
                await shot('idle');
                const available=await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram')!.clientWidth>=320);
                if(!available){await click(ACTION);assert.match(await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-status')!.textContent),/widen/);stable(before,await geometry());assert.equal(requests,startRequests);cases++;continue;}
                await key('Enter');await waitState('pending');await waitForCondition(()=>requests>startRequests,{description:'one provider request'});
                stable(before,await geometry());assert((await state()).focus,'focus lost during pending');assert.equal(requests,startRequests+1);
                assert.equal(await evaluate(()=>{const f=document.querySelector<HTMLElement>('.bpb-instagram-frame')!;f.focus();return document.activeElement===f;}),false,'an unpainted pending player must not take focus');
                await shot('pending');
                // A same-origin packaged renderer with an invalid grant reports an
                // authenticated error; this does not trust a page-origin message.
                await evaluate(()=>{const f=document.querySelector<HTMLIFrameElement>('.bpb-instagram-frame')!;f.src=f.src.split('#')[0]+'?invalid=1#'+'0'.repeat(48);});
                await waitState('error');stable(before,await geometry());assert((await state()).focus);
                await shot('error');
                await key('Space');await waitState('pending');await waitForCondition(()=>requests>=startRequests+2,{description:'fresh retry'});
                stable(before,await geometry());
                const pendingWidth=await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-frame')!.getBoundingClientRect().width);
                held=false;for(const response of waiting)provider(response);waiting.clear();await waitState('loaded');
                const loadedWidth=await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-frame')!.getBoundingClientRect().width);
                assert(Math.abs(pendingWidth-loadedWidth)<.1,`Instagram viewport changed during load: ${pendingWidth} → ${loadedWidth}`);
                stable(before,await geometry(),{expanded:true});assert.equal((await state()).frames,1,'one click enabled a second post');assert((await state()).focus);
                const remote=(await player())!;assert.equal(remote.parentBlocked,'yes');assert.equal(remote.extensionApi,'no');
                assert(remote.captionLength>0,'the provider must include its native caption');
                assert.equal(await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-media')!.getBoundingClientRect().height),620,'one provider measurement should size the completed post');
                if(screenshots)await screenshot(path.join(screenshots,`instagram-${kind}-${width}-${theme}-${enlarged?'large':'normal'}.png`));
                await key('Enter');await waitState('idle');stable(before,await geometry());
                held=true;await key('Enter');await waitState('pending');await key('Enter');await waitState('idle');stable(before,await geometry());
                held=false;for(const response of waiting)provider(response);waiting.clear();
                await patch({loadInstagramAutomatically:true});await waitState('loaded');
                await patch({loadInstagramAutomatically:false});await waitState('idle');assert.equal((await state()).frames,0);
                cases++;
            }
            assert.equal(cases,8);
            // Reproduce the actual lazy-loader failure with a same-origin fetch
            // that intentionally has no CORS permission for an opaque origin.
            held=false;await viewport({width:1000,height:900});
            await patch({theme:'light',loadInstagramAutomatically:false});
            await navigate(`${origin}/climber/ascent.aspx?aid=7654321`);await waitState('idle');
            await click(ACTION);await waitState('loaded');
            await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram')!.scrollIntoView({block:'start'}));
            const beforeVideo=await geometry(),beforeLoads=videoLoads;
            await nextSlide();
            const videoState=await waitForCondition(player,{description:'same-origin carousel video decoding',timeoutMs:20_000,
                isReady:s=>s?.videos.some(v=>v.width>0&&v.ready>=2&&v.time>0.25&&v.frames>=2)});
            assert.equal(videoLoads,beforeLoads+1);assert.equal(formSubmissions,0,'provider forms escaped the sandbox');
            for(const flag of ['parentBlocked','topBlocked','navigationBlocked'] as const)assert.equal(videoState![flag],'yes',flag);
            assert.equal(videoState!.extensionApi,'no');stable(beforeVideo,await geometry());
            // Provider links open an ordinary new tab; the report stays put.
            const readerUrl=await evaluate(()=>location.href);
            for(const selector of ['#fixture-profile','#fixture-profile-opener'])await openProviderLink(selector);
            // The rel=opener tab must really hold an opener, or its escape
            // attempts below test nothing.
            assert.equal(profileForms,2,'provider links did not escape the sandbox');assert.deepEqual(profileOpeners,['no','yes']);
            // Escape navigations start before the form submission that ended
            // each wait; the run's final check catches any later arrival.
            assert.equal(peakbaggerEscapes,0,'a provider tab navigated Peakbagger');assert.equal(await evaluate(()=>location.href),readerUrl);
            assert.equal(formSubmissions,0);stable(beforeVideo,await geometry());
            console.log(JSON.stringify({kind,fixtureCarouselPlayback:videoState!.videos,providerIsolation:true,providerLinks:{newTabs:profileForms,openers:profileOpeners}}));
            if(display){
                await waitForCondition(player,{description:'fixture terminal control',isReady:s=>s?.theme==='light'&&s.carousel.index===1&&!s.next});
                await patch({theme:'dark'});await waitForCondition(player,{description:'fixture live dark theme',isReady:s=>s?.theme==='dark'&&s.background==='rgb(32, 34, 36)'});
                stable(beforeVideo,await geometry());
                const count=requests;
                await displayConfig({__bpbInstagramDisplay:true,enabled:false});
                await waitForCondition(player,{description:'theme restoration preserves native controls',isReady:s=>s?.theme===null&&!s.next&&s.carousel.index===1&&s.background==='rgb(255, 255, 255)'});
                await displayConfig({__bpbInstagramDisplay:true,enabled:true,theme:'dark'});
                await waitForCondition(player,{description:'theme re-enabled preserves navigation',isReady:s=>s?.theme==='dark'&&s.carousel.index===1&&!s.next});
                assert.equal(requests,count);stable(beforeVideo,await geometry());
                console.log(JSON.stringify({kind,displayFixture:true,nativeNavigationUnchanged:true,themeRetained:true,restored:true,permissionFixture:'pregranted'}));
            }
            const beforeHelp=requests;
            await verifyReportImageHelp({kind,version,evaluate,navigate,viewport,patch,click,hover,press,screenshot,screenshots,origin});
            assert.equal(requests,beforeHelp,'image help contacted Instagram');
            for(const width of [1280,375]){
                await viewport({width,height:900});await patch({loadInstagramAutomatically:false,theme:'light',reportEditorMode:'rich'});
                await navigate(`${origin}/climber/ascentedit.aspx?aid=7654321`);
                await waitForCondition(()=>evaluate(()=>!!document.querySelector('.bpb-re-surface[contenteditable]')),{description:'Rich editor'});
                const count=requests;
                const pasted=await evaluate((url: string)=>{
                    const surface=document.querySelector<HTMLElement>('.bpb-re-surface[contenteditable]')!;surface.focus();
                    const snippet=`<blockquote class="instagram-media" data-instgrm-permalink="${url}"><a href="${url}">Post</a></blockquote><script src="https://evil.test/code.js"></script>`;
                    const data=new DataTransfer();data.setData('text/plain',snippet);
                    // Firefox's synthetic ClipboardEvent uses data/dataType;
                    // Chromium uses clipboardData. Neither touches the OS clipboard.
                    const event=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data,data:snippet,dataType:'text/plain'} as ClipboardEventInit);
                    surface.dispatchEvent(event);return {prevented:event.defaultPrevented,clipboard:event.clipboardData?.getData('text/plain'),html:surface.innerHTML};
                },POST);
                assert(pasted.prevented,`Rich paste was not handled: ${JSON.stringify(pasted)}`);
                await waitState('idle');assert.equal(requests,count,'paste contacted Instagram');
                await evaluate(()=>document.getElementById('bpb-report-editor')!.scrollIntoView({block:'start'}));
                if(screenshots)await screenshot(path.join(screenshots,`instagram-${kind}-editor-${width}.png`));
                await click('.bpb-instagram-as-link');
                assert.equal((await state()).count,0);
                await evaluate(()=>[...document.querySelectorAll<HTMLElement>('.bpb-re-mode')].find(b=>b.textContent==='Plain')!.click());
                const plain=await evaluate(()=>(document.getElementById('JournalText') as HTMLTextAreaElement).value);
                assert.match(plain,/Instagram post/);assert.doesNotMatch(plain,/script|iframe|evil\.test|instagram-media/);
                await evaluate((url: string)=>{const input=document.getElementById('JournalText') as HTMLTextAreaElement;input.value=url;input.dispatchEvent(new window.Event('input',{bubbles:true}));
                    [...document.querySelectorAll<HTMLElement>('.bpb-re-mode')].find(b=>b.textContent==='Markdown')!.click();},POST);
                await waitState('idle');
                await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-action')!.scrollIntoView({block:'center',behavior:'instant'}));
                const previewAvailable=await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram')!.clientWidth>=320);
                if(!previewAvailable){await click(ACTION);assert.match(await evaluate(()=>document.querySelector<HTMLElement>('.bpb-instagram-status')!.textContent),/widen/);assert.equal(requests,count);continue;}
                await click(ACTION);await waitState('loaded');
                const previewCount=requests;
                await evaluate(()=>{document.querySelector<HTMLElement>('.bpb-instagram-frame')!.dataset.verification='retained';});
                await type('.cm-content','\n\nAfter the post.');
                await waitForCondition(()=>evaluate(()=>document.querySelector('.bpb-re-preview')?.textContent?.includes('After the post.')),{description:'Markdown preview update'});
                assert(await evaluate(()=>!!document.querySelector('.bpb-instagram-frame[data-verification="retained"]')),'unrelated typing replaced the player');
                assert.equal(requests,previewCount,'unrelated typing reloaded Instagram');
                await evaluate(()=>[...document.querySelectorAll<HTMLElement>('.bpb-re-mode')].find(b=>b.textContent==='Plain')!.click());
                await waitForCondition(()=>evaluate(()=>!document.querySelector('.bpb-instagram-frame')),{description:'hidden preview unload'});
            }
            await navigate(`${origin}/climber/ascent.aspx?aid=7654321`);await waitState('idle');await click(ACTION);await waitState('loaded');
            const beforeBack=requests;await navigate(`${origin}/other`);await back();await waitState('idle');assert.equal(requests,beforeBack,'manual player reloaded on navigation restore');
            for(const width of [1000,375]){
                await patch({loadInstagramAutomatically:false,theme:width===1000?'dark':'light'});
                await waitForCondition(()=>control(()=>(document.getElementById('load-instagram-automatically') as HTMLInputElement).checked===false),{description:'off Instagram option'});
                const actual=await optionsShot(width,screenshots&&path.join(screenshots,`instagram-${kind}-options-${width}.png`));
                if(width===375){
                    await control(()=>{const style=document.createElement('style');style.textContent='#instagram-display-row .label span,#instagram-display-row .check span{font-size:22px!important}';document.head.append(style);document.getElementById('instagram-display-row')!.scrollIntoView({block:'center',behavior:'instant'});});
                }
                console.log(JSON.stringify({kind,optionsViewport:actual}));
                // Stub only the native permission result, leaving the shipped
                // controller, worker sync, keyboard and layout real. This does
                // not claim to exercise a browser-owned permission prompt.
                if(display){
                    const permissionCommand=(command: object)=>control((next: object)=>document.documentElement.setAttribute('data-bpb-permission-command',JSON.stringify(next)),command);
                    await permissionCommand({type:'setup'});
                    await waitForCondition(()=>control(()=>JSON.parse(document.documentElement.getAttribute('data-bpb-permission-state')||'{}').ready),{description:'permission result fixture ready'});
                    const optionState=()=>control(()=>{const input=document.getElementById('instagram-display-fixes') as HTMLInputElement;return {checked:input.checked,busy:input.getAttribute('aria-busy')==='true',
                        focus:document.activeElement===input,requests:JSON.parse(document.documentElement.getAttribute('data-bpb-permission-state')!).requests as number,scroll:document.querySelector('.content')!.scrollTop,boxes:[input,document.getElementById('capture-view-heading'),document.getElementById('capture-view'),document.getElementById('instagram-display-row'),document.getElementById('capture-report-heading')].map(node=>{const r=node!.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})};});
                    const anchor=await optionState();
                    const anchored=async()=>{const current=await optionState();assert(current.focus,'permission feedback lost keyboard focus');
                        assert(Math.abs(current.scroll-anchor.scroll)<=1,'permission feedback moved the reading position');
                        for(const [i,box]of current.boxes.entries())for(const [axis,value]of box.entries())assert(Math.abs(value-anchor.boxes[i][axis])<=1,`permission feedback moved the option or following content: ${JSON.stringify({anchor,current})}`);return current;};
                    try{
                        for(const result of [false,true,true]){
                            const before=await optionState();await optionKey();await waitForCondition(optionState,{description:'pending display access',isReady:s=>s.busy});
                            await optionKey();assert.equal((await anchored()).requests,before.requests+1,'busy keyboard activation repeated the permission request');
                            await permissionCommand({type:'settle',result});
                            await waitForCondition(optionState,{description:'settled display access',isReady:s=>!s.busy});await anchored();
                        }
                        assert.equal((await optionState()).checked,false,'permission removal should restore the unchecked option');
                    }finally{await permissionCommand({type:'restore'});}
                    console.log(JSON.stringify({kind,permissionOptionGeometry:true,viewport:actual,permissionResults:'stubbed',text:width===375?'22px':'normal'}));
                }
                await control(()=>document.getElementById('load-instagram-automatically')!.click());
                await waitForCondition(()=>control(async()=>{const api=(globalThis as { browser?: typeof chrome }).browser||globalThis.chrome;const local=await api.storage.local.get('bpbDeviceSettings');const sync=await api.storage.sync.get('bpbSettings');return {local:local.bpbDeviceSettings as { settings?: Record<string, unknown> } | undefined,sync:sync.bpbSettings as object | undefined};}),
                    {description:'device-local Instagram consent',isReady:s=>s.local?.settings?.loadInstagramAutomatically===true&&!Object.hasOwn(s.sync||{},'loadInstagramAutomatically')});
                await patch({loadInstagramAutomatically:false});
            }
            assert.equal(peakbaggerEscapes,0,'a provider tab navigated Peakbagger');
            console.log(JSON.stringify({kind,version,hidden:true,cases,viewports:['1000x900','375x900'],themes:['light','dark'],text:['normal','26px'],requests,connects}));
        }
        await resources.dispose();
    } catch(error){await resources.dispose(error as null);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const [kind,...args]=process.argv.slice(2);
    if(args.some(arg=>arg!=='--live'&&arg!=='--display'&&!arg.startsWith('--screenshots='))){console.error('Unknown Instagram verification argument');process.exitCode=1;}
    else verifyInstagram(kind,{live:args.includes('--live'),display:args.includes('--display'),screenshots:args.find(a=>a.startsWith('--screenshots='))?.slice(14)}).catch(error=>{console.error(error);process.exitCode=1;});
}
