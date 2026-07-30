import * as pdfjsLib from '/vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';

const canvas = document.getElementById('pdf-canvas');
const ctx = canvas.getContext('2d');
const pageInfo = document.getElementById('pdf-page-info');
const zoomInfo = document.getElementById('pdf-zoom-info');
const errorBox = document.getElementById('pdf-error');

let pdfDoc = null;
let pageNum = 1;
let scale = 1.25;
let rendering = false;
let pendingPage = null;

function renderPage(num) {
  rendering = true;
  pdfDoc.getPage(num).then((page) => {
    const viewport = page.getViewport({ scale });
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const renderTask = page.render({
      canvasContext: ctx,
      viewport,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null,
    });
    renderTask.promise.then(() => {
      rendering = false;
      if (pendingPage !== null) {
        const next = pendingPage;
        pendingPage = null;
        renderPage(next);
      }
    });
  });
  pageInfo.textContent = `${num} / ${pdfDoc.numPages}`;
  zoomInfo.textContent = `${Math.round(scale * 100)} %`;
}

function queueRenderPage(num) {
  if (rendering) pendingPage = num;
  else renderPage(num);
}

document.getElementById('pdf-prev').addEventListener('click', () => {
  if (pageNum <= 1) return;
  pageNum -= 1;
  queueRenderPage(pageNum);
});

document.getElementById('pdf-next').addEventListener('click', () => {
  if (!pdfDoc || pageNum >= pdfDoc.numPages) return;
  pageNum += 1;
  queueRenderPage(pageNum);
});

document.getElementById('pdf-zoom-in').addEventListener('click', () => {
  if (scale >= 3) return;
  scale = Math.min(3, scale + 0.25);
  queueRenderPage(pageNum);
});

document.getElementById('pdf-zoom-out').addEventListener('click', () => {
  if (scale <= 0.5) return;
  scale = Math.max(0.5, scale - 0.25);
  queueRenderPage(pageNum);
});

pdfjsLib
  .getDocument({ url: new URL(canvas.dataset.url, window.location.origin) })
  .promise.then((doc) => {
    pdfDoc = doc;
    renderPage(pageNum);
  })
  .catch((err) => {
    console.error('Chargement du PDF impossible :', err);
    errorBox.classList.remove('hidden');
  });
