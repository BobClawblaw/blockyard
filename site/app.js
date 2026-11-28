// BlockYard GitHub Pages interactions: comparison filters, gallery filters, lightbox, copy button.
(() => {
  // Comparison category tabs
  const cmpRows = [...document.querySelectorAll('#cmpTable tbody tr')];
  document.querySelectorAll('.ftab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.cat;
      document.querySelectorAll('.ftab').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
      cmpRows.forEach((tr) => tr.classList.toggle('hidden', cat !== 'all' && tr.dataset.cat !== cat));
    });
  });

  // Gallery category tabs
  const shots = [...document.querySelectorAll('#galleryGrid .shot')];
  document.querySelectorAll('.gtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.gcat;
      document.querySelectorAll('.gtab').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
      shots.forEach((fig) => fig.classList.toggle('hidden', cat !== 'all' && fig.dataset.gcat !== cat));
    });
  });

  // Screenshot lightbox
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lbImg');
  const lbCap = document.getElementById('lbCap');
  const closeLb = () => { lb?.classList.add('hidden'); if (lbImg) lbImg.src = ''; };
  shots.forEach((fig) => {
    fig.addEventListener('click', () => {
      const img = fig.querySelector('img');
      const cap = fig.querySelector('figcaption')?.textContent?.trim() ?? '';
      if (!img || !lb || !lbImg) return;
      lbImg.src = img.src;
      lbImg.alt = img.alt;
      if (lbCap) lbCap.textContent = cap;
      lb.classList.remove('hidden');
    });
  });
  document.getElementById('lbClose')?.addEventListener('click', closeLb);
  document.getElementById('lbCloseScrim')?.addEventListener('click', closeLb);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLb(); });

  // Copy quick-start snippet
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = document.getElementById(btn.dataset.copyTarget);
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.textContent.trim());
        btn.textContent = 'Copied';
        btn.classList.add('ok');
        setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('ok'); }, 1500);
      } catch {
        btn.textContent = 'Select & copy';
      }
    });
  });
})();
