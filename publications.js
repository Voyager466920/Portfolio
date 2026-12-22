import * as THREE from 'three';

const pdfBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/build/';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const id = name => document.getElementById(name);
const clamp = t => Math.min(1, Math.max(0, t));
const ease = t => t*t*(3-2*t);

async function loadPDF(paper) {
  const pdfjs = await import(pdfBase + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfBase + 'pdf.worker.min.mjs';
  return pdfjs.getDocument({url: paper.file, isEvalSupported: false});
}

async function raster(doc, number, width) {
  const page = await doc.getPage(number);
  const viewport = page.getViewport({scale:width / page.getViewport({scale:1}).width});
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({canvasContext:canvas.getContext('2d'), viewport}).promise;
  return canvas;
}

export function setupPublications({world, loader, papers, onPrint, onExit}) {
  const printer = new THREE.Group();
  world.add(printer);
  const controls = id('printControls'), pickUp = id('pickUp'), status = id('printStatus');
  const reader = id('paperReader'), leaf = id('leaf'), viewport = id('viewport');
  const previous = id('previousPage'), next = id('nextPage');
  const focus = new THREE.Vector3(1.04,-0.76,1.02);
  const landing = new THREE.Vector3(), origin = new THREE.Vector3();
  const rotation = new THREE.Quaternion(), targetRotation = new THREE.Quaternion();
  const aimed = new THREE.PerspectiveCamera();
  let phase = 'idle', since = 0, job = 0, turn = 0, placed = false;
  let sheet, paper, doc, current = 1, zoom = 1, printed, lamp;

  function placePrinter(floor) {
    printer.position.set(1.04,floor,0.02);
    loader.load('models/printer.glb', gltf => {
      const root=gltf.scene, box=new THREE.Box3().setFromObject(root);
      const offset=box.getCenter(new THREE.Vector3());
      offset.y=box.min.y;
      const scale=1.56/(box.max.x-box.min.x);
      root.position.sub(offset);
      const group=new THREE.Group();
      group.add(root);
      group.rotation.y=Math.PI;
      group.scale.setScalar(scale);
      printer.add(group);
      // The sample print is a separate mesh in the Poly by Google model.
      root.getObjectByName('Box023').visible=false;
      // Replace the dummy brand on the front panel with a readable label.
      root.getObjectByName('Text002').visible=false;
      const panel=document.createElement('canvas');
      panel.width=512; panel.height=118;
      const ink=panel.getContext('2d');
      ink.fillStyle='#262c31'; ink.fillRect(0,0,512,118);
      ink.fillStyle='#e6ebe7'; ink.textAlign='center';
      ink.font='bold 81px monospace'; ink.fillText('PAPERS',256,88);
      const labelMap=new THREE.CanvasTexture(panel);
      labelMap.colorSpace=THREE.SRGBColorSpace;
      const label=new THREE.Mesh(new THREE.PlaneGeometry(.36,.082),new THREE.MeshBasicMaterial({map:labelMap}));
      label.position.set(.017,.412,.529);
      printer.add(label);
      const stock=new THREE.Mesh(new THREE.BoxGeometry(.92,.58,.035),new THREE.MeshStandardMaterial({color:0xf8f6ee}));
      stock.position.set(0,.94,-.63);
      stock.rotation.x=-.28;
      printer.add(stock);
      root.traverse(obj=>{
        if(!obj.isMesh) return;
        if(obj.material.name==='02___Default') obj.material.color.setScalar(0.87);
        if(obj.name==='Cylinder027') {
          lamp=obj.material=obj.material.clone();
          lamp.color.setHex(0x88c056);
          lamp.emissive.setHex(0x3e5c20);
        }
      });
      placed=true;
    }, undefined, () => {
      id('openPrinter').querySelector('.hint-sub').textContent='Read a paper';
    });
  }

  // Feed a page out of the slot at constant physical scale, revealing only
  // the portion outside the printer. The leading edge bends over the tray.
  function feed(t) {
    const g=sheet.geometry, pos=g.attributes.position, uv=g.attributes.uv;
    const length=sheet.userData.length, advance=t*length;
    for(let i=0;i<pos.count;i++){
      const s=1-Math.floor(i/2)/36, d=s*advance;
      const over=clamp((d-0.50)/0.32);
      const bow=Math.sin(Math.PI*s)*0.038*t;
      pos.setY(i,0.122+bow-0.093*ease(over));
      pos.setZ(i,0.51+d);
      uv.setY(i,t*(1-s));
    }
    pos.needsUpdate=uv.needsUpdate=true;
    g.computeBoundingSphere();
  }
  function addSheet(canvas) {
    const tex=new THREE.CanvasTexture(canvas);
    tex.colorSpace=THREE.SRGBColorSpace; tex.anisotropy=8;
    const width=Math.min(1.04,1.42*canvas.width/canvas.height);
    const geo=new THREE.PlaneGeometry(width,1,1,36);
    sheet=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({map:tex,side:THREE.DoubleSide}));
    sheet.userData.length=width*canvas.height/canvas.width;
    sheet.frustumCulled=false;
    printer.add(sheet);feed(0);
  }
  function removeSheet(){
    if(!sheet) return;
    printer.remove(sheet);
    sheet.material.map.dispose();sheet.material.dispose();sheet.geometry.dispose();sheet=null;
  }

  // Start fetching the reader while the visitor chooses a publication.
  // Only the selected paper is downloaded.
  function prepareReader() {
    import(pdfBase + 'pdf.min.mjs').catch(() => {});
  }

  function addPaper(item) {
    const entry = document.createElement('article');
    entry.innerHTML = '<img alt=""><div><small></small><h3></h3><p></p><div class="pub-actions"><button>Print paper</button></div></div>';
    const thumb = entry.querySelector('img');
    thumb.src = item.cover;
    thumb.decoding = 'async';
    entry.querySelector('small').textContent = item.venue + ' · ' + item.pages + ' pages';
    entry.querySelector('h3').textContent = item.title;
    const authors = entry.querySelector('p');
    item.authors.split(', ').forEach((author, i) => {
      if (i) authors.append(', ');
      if (author === 'Joonha Park') {
        const strong = document.createElement('strong');
        strong.textContent = author;
        authors.append(strong);
      } else authors.append(author);
    });
    if (item.license) {
      const license = document.createElement('a');
      license.className = 'license';
      license.href = item.license;
      license.target = '_blank';
      license.rel = 'noopener noreferrer';
      license.textContent = 'CC BY 4.0';
      entry.querySelector('.pub-actions').append(license);
    }
    entry.querySelector('button').onclick = () => start(item, thumb);
    id('documents').append(entry);
  }
  papers.forEach(addPaper);
  if (!papers.length) id('documents').textContent = 'No publications yet.';

  const download = id('downloadStatus');
  let loadingTask, secondPage;

  function cancelPending() {
    job++;
    turn++;
    if (loadingTask) loadingTask.destroy().catch(() => {});
    loadingTask = doc = printed = secondPage = null;
    download.hidden = true;
    phase = 'idle';
  }

  function leave() {
    cancelPending();
    if (reader.open) reader.close();
    if (lamp) lamp.emissiveIntensity = 1;
    controls.hidden = pickUp.hidden = true;
    leaf.replaceChildren();
    removeSheet();
    onExit();
  }

  // The print animation and first page never wait for PDF.js or a full download.
  async function loadRemaining(item, thumb, token) {
    try {
      const task = await loadPDF(item);
      if (token !== job) {
        task.promise.catch(() => {});
        task.destroy().catch(() => {});
        return;
      }
      loadingTask = task;
      task.onProgress = ({loaded, total}) => {
        if (token === job && total && !doc)
          download.textContent = 'Loading ' + Math.min(99, Math.round(100 * loaded / total)) + '%';
      };
      const pdf = await task.promise;
      if (token !== job) return;
      doc = pdf;
      if (!thumb.naturalWidth) {
        const original = await raster(doc, 1, 1680);
        if (token !== job) return;
        printed.getContext('2d').drawImage(original, 0, 0, printed.width, printed.height);
        if (sheet) sheet.material.map.needsUpdate = true;
      }
      download.hidden = true;
      next.disabled = doc.numPages < 2;
      if (doc.numPages > 1) {
        // Warm up just the next sheet, with no off-screen book-sized cache.
        secondPage = raster(doc, 2, 1760).catch(() => null);
      }
    } catch (err) {
      if (token !== job) return;
      console.warn('Document unavailable', err);
      download.textContent = 'Preview only';
      download.hidden = false;
    }
  }

  function start(item, thumb) {
    if (phase !== 'idle') return;
    const token = ++job;
    paper = item;
    phase = 'printing';
    since = performance.now();
    download.hidden = false;
    download.textContent = 'Loading PDF…';
    current = 1;
    next.disabled = true;
    onPrint();
    // Use the same full-resolution first page as the catalogue thumbnail.
    printed = document.createElement('canvas');
    printed.width = thumb.naturalWidth || 1680;
    printed.height = thumb.naturalHeight || 2175;
    const ink = printed.getContext('2d');
    function paint(image) {
      if (token !== job) return;
      ink.drawImage(image, 0, 0, printed.width, printed.height);
      if (sheet) sheet.material.map.needsUpdate = true;
    }
    if (thumb.complete && thumb.naturalWidth) {
      paint(thumb);
    } else {
      ink.fillStyle = '#fff';
      ink.fillRect(0, 0, printed.width, printed.height);
      ink.fillStyle = '#222';
      ink.font = '54px Georgia';
      ink.fillText(item.title, 80, 250, printed.width - 160);
      thumb.decode().then(() => paint(thumb)).catch(() => {});
    }
    loadRemaining(item, thumb, token);
    if (!placed) { openReader(); return; }
    addSheet(printed);
    controls.hidden = false;
    status.textContent = 'Printing…';
    id('leavePrint').focus({preventScroll:true});
  }

  function update(now,camera) {
    if(phase!=='printing' && phase!=='ready' && phase!=='reading') return;
    const elapsed=reduced.matches ? 4000 : now-since;
    const travel=ease(clamp(elapsed/780));
    const progress=clamp((elapsed-545)/1230);
    if(phase==='printing') {
      if(lamp) lamp.emissiveIntensity=1.8+1.4*Math.sin(elapsed/58);
      feed(progress+0.004*Math.sin(progress*22*Math.PI));
      if(progress===1) {
        if(lamp) lamp.emissiveIntensity=1;
        phase='ready';status.textContent='';pickUp.hidden=false;
        pickUp.focus({preventScroll:true});
      }
    }
    if(!sheet) return;
    // A single camera move from the CRT to the printer; keep the feed in view.
    if(!sheet.userData.started) {
      origin.copy(camera.position);rotation.copy(camera.quaternion);
      sheet.userData.started=true;
    }
    const dist=Math.max(4.34,2.92/camera.aspect);
    landing.set(focus.x+0.08, focus.y+dist*0.71,focus.z+dist*0.704);
    aimed.position.copy(landing);aimed.lookAt(focus);targetRotation.copy(aimed.quaternion);
    camera.position.lerpVectors(origin,landing,travel);
    camera.quaternion.slerpQuaternions(rotation,targetRotation,travel);
    camera.updateMatrixWorld();
  }

  function hit(ray) {
    if (phase !== 'idle' && phase !== 'ready') return false;
    return ray.intersectObject(printer, true).length > 0;
  }
  function read() {
    if (phase === 'ready') openReader();
  }
  id('leavePrint').onclick = leave;
  pickUp.onclick = read;

  function fit() {
    if(!leaf.firstElementChild) return;
    const ratio=leaf.firstElementChild.width/leaf.firstElementChild.height;
    leaf.style.width=Math.round(Math.min(viewport.clientWidth-24,(viewport.clientHeight-24)*ratio)*zoom)+'px';
    viewport.classList.toggle('swipe',zoom===1);
    id('zoomOut').disabled=zoom<=1;
    id('zoomIn').disabled=zoom>=4;
  }
  function setZoom(level) {
    const left=(viewport.scrollLeft+viewport.clientWidth/2)/viewport.scrollWidth;
    const top=(viewport.scrollTop+viewport.clientHeight/2)/viewport.scrollHeight;
    zoom=Math.max(1,Math.min(4,level));
    fit();
    viewport.scrollLeft=left*viewport.scrollWidth-viewport.clientWidth/2;
    viewport.scrollTop=top*viewport.scrollHeight-viewport.clientHeight/2;
  }
  async function page(n) {
    const total = doc?.numPages || paper.pages;
    if (!reader.open || n < 1 || n > total || (!doc && n !== 1)) return;
    const key=++turn, forward=n>current;
    previous.disabled=next.disabled=true;
    id('pageCount').textContent='… / '+total;
    try {
      let fresh = n === 1 ? printed : null;
      if (n === 2 && secondPage) {
        const pending = secondPage;
        secondPage = null;
        fresh = await pending;
        if (key !== turn) return;
      }
      if (!fresh) fresh = await raster(doc, n, 1760);
      if(key!==turn) return;
      fresh.getAnimations().forEach(animation=>animation.cancel());
      fresh.className='';
      fresh.setAttribute('aria-label',paper.title+' · '+n);
      const old=leaf.firstElementChild;
      if(old && old!==fresh && !reduced.matches) {
        const copy=old;
        const angle=forward?-88:88;
        copy.className='turning';
        copy.style.transformOrigin=forward?'left center':'right center';
        copy.animate([{transform:'perspective(1100px) rotateY(0)',filter:'brightness(1)'},{transform:'perspective(1100px) rotateY('+angle+'deg)',filter:'brightness(.7)'}],{duration:340,easing:'ease-in',fill:'forwards'}).finished.then(()=>copy.remove()).catch(()=>{});
        leaf.prepend(fresh);
      } else leaf.replaceChildren(fresh);
      current=n;fit();viewport.scrollTo(0,0);
      id('pageCount').textContent=n+' / '+total;
    } catch(err) {
      console.warn('Page rendering failed',err);
      if(key===turn) id('pageCount').textContent='Use PDF ↗';
    } finally {
      if(key===turn) {previous.disabled=current===1;next.disabled=!doc || current===doc.numPages;}
    }
  }
  function openReader() {
    phase='reading';current=1;zoom=1;
    controls.hidden=true;
    id('readerTitle').textContent=paper.venue+' · '+paper.title;
    id('originalPdf').href=paper.url;
    reader.showModal();
    page(1);
  }
  previous.onclick=()=>page(current-1);next.onclick=()=>page(current+1);
  id('zoomIn').onclick=()=>setZoom(zoom+0.5);
  id('zoomOut').onclick=()=>setZoom(zoom-0.5);
  id('fitPage').onclick=()=>setZoom(1);
  id('backToDesk').onclick=leave;
  reader.addEventListener('cancel',e=>{e.preventDefault();leave();});
  document.addEventListener('keydown',e=>{
    if(!reader.open) return;
    if(e.key==='ArrowRight') next.click();
    else if(e.key==='ArrowLeft') previous.click();
    else if(e.key==='+' || e.key==='=') id('zoomIn').click();
    else if(e.key==='-') id('zoomOut').click();
    else return;
    e.preventDefault();
  });
  let touchStart;
  viewport.addEventListener('touchstart', e=>{
    touchStart=e.touches.length===1 && zoom===1 ? e.touches[0] : null;
  }, {passive:true});
  viewport.addEventListener('touchcancel', ()=>{touchStart=null;});
  viewport.addEventListener('touchend', e=>{
    if(!touchStart || zoom!==1 || e.touches.length) return;
    const end=e.changedTouches[0];
    const dx=end.clientX-touchStart.clientX, dy=end.clientY-touchStart.clientY;
    touchStart=null;
    if(Math.abs(dx)>45 && Math.abs(dx)>1.6*Math.abs(dy)) (dx<0 ? next : previous).click();
  }, {passive:true});
  viewport.addEventListener('dblclick',()=>setZoom(zoom===1?2:1));
  window.addEventListener('resize',()=>{ if(reader.open) fit(); });
  return { hit, read, leave, cancelPending, placePrinter, prepareReader, update };
}
