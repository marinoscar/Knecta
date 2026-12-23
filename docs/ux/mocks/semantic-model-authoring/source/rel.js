// The relationship form, shared by mocks 05 and 06.
const relForm = `
  <div>${tf('Name *', 'returns_to_orders', 'mono')}${helpText('Proposed from the two datasets; you can change it')}</div>
  <div class="g2">${sel('From dataset *', '<span class="mono" style="font-size:13.5px">returns</span>')}${sel('To dataset *', '<span class="mono" style="font-size:13.5px">orders</span>')}</div>
  <div class="col" style="gap:10px">
    <div class="sech"><h3>Column pairs</h3><span class="btn sm o">${ic('add','s')}Add pair</span></div>
    <div class="pair">${sel('Column of returns', '<span class="mono" style="font-size:13.5px">order_id</span>')}<span class="eq">=</span>${sel('Column of orders', '<span class="mono" style="font-size:13.5px">order_id</span>')}<span class="iconbtn" title="Remove pair">${ic('delo')}</span></div>
  </div>
  <div class="g2">
    <div>${sel('Cardinality', 'Many to one')}${helpText('Many returns for one order')}</div>
    ${tf('Description', 'Each return belongs to one order.')}
  </div>`;
const stat = (v, l, bad) => `<div class="statb ${bad ? 'bad' : ''}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
