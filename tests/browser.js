/* Same-origin browser harness. All form requests below are mocked; no email is sent. */
(async () => {
  const frame=document.querySelector('#site'),results=document.querySelector('#results');
  let passed=0,failed=0;
  function check(condition,message) {
    const li=document.createElement('li');li.textContent=(condition?'PASS: ':'FAIL: ')+message;
    if(condition)passed++;else{failed++;li.className='fail';}results.append(li);
  }
  // Chromium can deliver resource timing entries after the iframe load event,
  // especially for CSS backgrounds. Wait for the first matching transfer,
  // then check the complete list for duplicates and wrong breakpoints.
  async function photoResources(pattern) {
    const entries=()=>frame.contentWindow.performance.getEntriesByType('resource').filter(r=>pattern.test(r.name));
    for(let n=0;n<60&&!entries().length;n++)await new Promise(resolve=>setTimeout(resolve,25));
    await new Promise(resolve=>frame.contentWindow.requestAnimationFrame(resolve));
    return entries();
  }
  async function load(url,width=375) {
    frame.style.width=width+'px';
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('Page load timed out: '+url)),15000);
      frame.onload=()=>{clearTimeout(timeout);resolve();};
      // Force a document load even when the harness last replaced this URL.
      if(frame.contentWindow.location.href===new URL('../'+url,location.href).href)frame.contentWindow.location.reload();
      else frame.src='../'+url;
    });
    const doc=frame.contentDocument;
    doc.querySelectorAll('form[data-inquiry],#training-registration,#camp-registration').forEach(form=>form.action='https://formspree.io/f/testform');
    await doc.fonts.ready;
    await new Promise(resolve=>frame.contentWindow.requestAnimationFrame(()=>frame.contentWindow.requestAnimationFrame(resolve)));
    const numeric=[...doc.querySelectorAll('input[type="number"]:not([data-native-number])')].filter(el=>el.step!=='any' && !el.closest('.honeypot,[aria-hidden="true"]'));
    for(let i=0;i<100 && numeric.some(el=>!el.closest('.ss-number-stepper'));i++)await new Promise(resolve=>setTimeout(resolve,10));
    return doc;
  }
  // Check opaque surfaces where the rendered foreground/background are known.
  function panelContrast(doc) {
    const win=doc.defaultView;
    const surfaces='.home-local-guide, .discovery-reading, .venue-card, .contact-themed-page .registration-info, .private-registration .quick-panel, .private-registration .registration-info, .private-hero, .private-program-grid article, .private-lesson, .privacy-articles, .editorial-split, .public-registration .quick-panel, .registration-record';
    function luminance(rgb) {
      const [r,g,b]=rgb.map(value=>{
        const channel=Number(value)/255;
        return channel<=.04045 ? channel/12.92 : ((channel+.055)/1.055)**2.4;
      });
      return .2126*r+.7152*g+.0722*b;
    }
    const failures=[];
    for (const panel of doc.querySelectorAll(surfaces)) {
      const fill=win.getComputedStyle(panel).backgroundColor;
      if (fill.startsWith('rgb(') && luminance(fill.match(/[\d.]+/g)) > .15) {
        failures.push(`${panel.className} has a light background`);
      }
      for (const el of panel.querySelectorAll('h1,h2,h3,p,summary,a,dt,dd,label,legend,li,strong')) {
        if (el.closest('[aria-hidden="true"],.sr-only') || !el.getClientRects().length || ![...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim())) continue;
        const text=win.getComputedStyle(el);
        let background;
        for (let parent=el;parent;parent=parent.parentElement) {
          const style=win.getComputedStyle(parent);
          if (style.backgroundImage!=='none' || Number(style.opacity)<1) break;
          if (style.backgroundColor.startsWith('rgb(')) {background=style.backgroundColor;break;}
          if (style.backgroundColor!=='rgba(0, 0, 0, 0)') break;
        }
        if (!background || !text.color.startsWith('rgb(')) continue;
        const fg=luminance(text.color.match(/[\d.]+/g)), bg=luminance(background.match(/[\d.]+/g));
        const ratio=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
        const size=parseFloat(text.fontSize);
        const large=size>=24 || (size>=18.67 && Number(text.fontWeight)>=700);
        if (ratio+.005<(large?3:4.5)) failures.push(el.textContent.trim().slice(0,32)+' ('+ratio.toFixed(1)+')');
      }
    }
    return failures;
  }
  const change=(doc,id,value)=>{const el=doc.getElementById(id);el.value=value;el.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));};
  const formLabel=(doc,name)=>doc.querySelector('form').elements.namedItem(name).labels[0].textContent;
  try {
    const inquiryRoutes={private:'private-coaching-inquiry.html',smallgroup:'small-group-training-inquiry.html',goalkeeping:'goalkeeping-inquiry.html'};
    const inquiryPages=Object.values(inquiryRoutes);
    const pages=['pro-d-camp-registration.html','index.html','programs.html','program-private-small-group.html',...inquiryPages,'match-analysis.html','methodology.html','privacy.html','locations.html','contact.html','camps.html','christmas-camp-registration.html','boxing-camp-registration.html','boxing-camp-registration.html?kind=dropin','selectivo.html','registration.html?sessionId=wednesday&type=pass4','registration.html?sessionId=wednesday&type=dropin','registration.html?sessionId=tuesday&type=dropin','registration-thank-you.html'];
    const paths=['programs.html','camps.html','program-private-small-group.html','methodology.html','locations.html','contact.html'];
    for(const width of [320,375,430,900,1024,1440]) {
      let sharedMenu;
      for(const page of pages) {
        const doc=await load(page,width);
        const coachingInquiry=inquiryPages.includes(page);
        if (width===375 || width===1440) {
          const unreadable=panelContrast(doc);
          check(!unreadable.length,`${page} at ${width}px has readable panel text: ${unreadable.join(', ')}`);
        }
        const overflow=doc.documentElement.scrollWidth-doc.documentElement.clientWidth;
        const oversized=[...doc.body.querySelectorAll('*')].filter(el=>el.getBoundingClientRect().right>doc.documentElement.clientWidth+1).slice(0,4).map(el=>el.className).join(', ');
        check(overflow<=1,`${page} at ${width}px has no horizontal overflow${overflow>1?' ('+overflow+'px; '+oversized+')':''}`);
        const header=doc.querySelector('.site-header').getBoundingClientRect();
        check(doc.fonts.check('700 16px Manrope') && !doc.querySelector('link[href*="fonts.googleapis.com"],link[href*="fonts.gstatic.com"]'),`${page} at ${width}px renders its local brand font without Google font connections`);
        check(Math.abs(header.left)<=1 && Math.abs(header.right-doc.documentElement.clientWidth)<=1,`${page} at ${width}px has navigation across the full screen width`);
        const brandImages=[...doc.querySelectorAll('img.brand-logo')];
        if(page==='index.html'){
          check(brandImages.length===2 && brandImages.every(img=>new URL(img.currentSrc).pathname.endsWith('/site-photos/star-soccer-logo-768.webp')), `Homepage at ${width}px uses the lightweight logo in the header and footer`);
        }
        check(brandImages.length>=1 && brandImages.every(img=>new URL(img.getAttribute('src'), location.href).pathname.endsWith('/logo-star-soccer-minimalized.svg') && img.complete && img.naturalWidth > 0), `${page} at ${width}px loads the current Star Soccer logo in the header and footer`);
        check(doc.querySelector('link[rel="icon"]')?.getAttribute('href')?.includes('star-soccer-favicon.svg'), `${page} at ${width}px uses the new star favicon`);
        const nav=doc.querySelector('#primary-navigation');
        const links=[...nav.querySelectorAll('a')];
        const current=coachingInquiry || page==='match-analysis.html'?'program-private-small-group.html':page.split('?')[0];
        check(JSON.stringify(links.map(link=>link.getAttribute('href')))===JSON.stringify(paths) &&
          links.every(link=>link.hasAttribute('aria-current')===(link.getAttribute('href')===current)),
          `${page} at ${width}px keeps the shared link order and marks the current page`);
        const toggle=doc.querySelector('.mobile-nav-toggle');
        if(width<=900) toggle.click();
        const navStyle=doc.defaultView.getComputedStyle(nav),linkStyle=doc.defaultView.getComputedStyle(links.find(link=>!link.classList.contains('active')));
        const menu=JSON.stringify([header.height,nav.clientWidth,navStyle.gap,navStyle.padding,linkStyle.font,linkStyle.padding,linkStyle.color]);
        sharedMenu??=menu;
        check(menu===sharedMenu,`${page} at ${width}px uses the same menu geometry and typography (${menu})`);
        if(width<=900) toggle.click();
        for (const link of doc.querySelectorAll('main nav a[href^="#"]')) {
          if (!link.getClientRects().length || !link.hash) continue;
          const target=doc.getElementById(decodeURIComponent(link.hash.slice(1)));
          check(target?.getClientRects().length > 0,`${page} at ${width}px has a visible destination for ${link.hash}`);
        }
        const numeric=[...doc.querySelectorAll('input[type="number"]:not([data-native-number])')].filter(el=>el.step!=='any' && !el.closest('.honeypot,[aria-hidden="true"]'));
        if(numeric.length){
          check(numeric.every(el=>el.closest('.ss-number-stepper') && el.labels.length && !el.closest('label')),`${page} at ${width}px enhances number fields while preserving an associated label`);
          check(numeric.every(el=>[...el.closest('.ss-number-stepper').querySelectorAll('button')].length===2 && [...el.closest('.ss-number-stepper').querySelectorAll('button')].every(button=>button.type==='button' && button.getAttribute('aria-controls')===el.id && button.getAttribute('aria-label') && (!el.getClientRects().length || button.getBoundingClientRect().width>=44 && button.getBoundingClientRect().height>=44))),`${page} at ${width}px has labelled 44px visible minus and plus controls that cannot submit the form`);
        }
        if(page==='index.html') {
          const heroImage=doc.querySelector('.home-training-photo img');
          await heroImage.decode();
          const heroPhotos=await photoResources(/\/site-photos\/(?:[^/]+\/)?home-/);
          check(heroPhotos.length===1 && heroPhotos[0].name===heroImage.currentSrc && heroImage.currentSrc.includes(width<=700?'home-mobile-':'home-wide-') && heroImage.currentSrc.endsWith('.avif'),`Homepage at ${width}px downloads one responsive winter camp hero`);
          const camps=doc.querySelector('.hero-action-camps');
          const lessons=doc.querySelector('.hero-action-panel .hero-action[href="programs.html?age=youth#sessions"]');
          check(lessons?.querySelector('.hero-action-title').textContent==='Soccer Lessons Vancouver' && lessons.getClientRects().length, `Homepage at ${width}px shows the weekly soccer lessons action`);
          check(camps && camps.getAttribute('href')==='camps.html' && /School Day Off Camps · Feb 11–12/.test(camps.textContent) && camps.textContent.includes('$100 two half days') && camps.textContent.includes('$170 two full days') && camps.textContent.includes('$60 per 3-hour drop-in') && !doc.querySelector('a[href="pro-d-camp-registration.html"]'),`Homepage at ${width}px leads with School Day Off Camps and omits the expired Pro-D signup`);
          check(camps && camps.getClientRects().length && camps.getBoundingClientRect().height>=48,`Homepage at ${width}px shows a large camp action`);
          check(camps && camps.querySelector('.hero-action-title').textContent.trim()==='Soccer Camps Vancouver →' && !camps.textContent.includes('$250'),`Homepage at ${width}px leads with a descriptive soccer camp action`);
          check(doc.querySelector('h1').textContent === 'Soccer Lessons in Vancouver' && doc.querySelector('h1 + p')?.textContent === 'Weekly groups for ages 6–16 in Kitsilano.',`Homepage at ${width}px describes the weekly service, ages and location`);
          const profiles=[...doc.querySelectorAll('#coaching-team .home-coach-card')];
          for(const [coach,preference] of [['Valentinos Dinglis','valentinos'],['Romeo Dinglis','romeo']]){
            const card=profiles.find(profile=>profile.querySelector('h3')?.textContent.trim()===coach);
            const links=card?.querySelectorAll('a');
            const link=links?.[0];
            check(links?.length===1 && link.getAttribute('href')===`private-coaching-inquiry.html?coach=${preference}` &&
              link.getBoundingClientRect().height>=44 && link.getBoundingClientRect().width>=44,`${coach} has one usable private inquiry link at ${width}px`);
          }
          for(const coach of ['Evan Lycos','Owen Soroka']){
            const card=profiles.find(profile=>profile.querySelector('h3')?.textContent.trim()===coach);
            check(card?.querySelector('p')?.textContent.trim() && !card.querySelector('a[href*="private-coaching-inquiry"],a[href*="coach="]'),`${coach} retains a homepage bio without a private inquiry link at ${width}px`);
          }
          const sidebarCards=[...doc.querySelectorAll('#coaching-team .home-cta-stack > .home-cta-card')];
          const sidebarDestinations=['registration.html?sessionId=tuesday&type=dropin','methodology.html','camps.html#camp-weeks'];
          check(sidebarCards.length===3 && sidebarCards.every((card,i)=>{
            const link=card.querySelector('.home-camps-cta-button');
            return link && link.getAttribute('href')===sidebarDestinations[i] && link.getClientRects().length && link.getBoundingClientRect().height>=44;
          }),`Homepage at ${width}px has three usable options beside the coaching cards`);
          check(sidebarCards[2]?.textContent.includes('Upcoming soccer camps') && sidebarCards[2]?.textContent.includes('Kitsilano Turf') && profiles.length===4,`Homepage at ${width}px keeps upcoming camps beside all four coaching profiles`);
          const lead=doc.querySelector('.immersive-hero-lead').getBoundingClientRect(),actions=doc.querySelector('.hero-action-panel').getBoundingClientRect(),heroPhoto=doc.querySelector('.home-training-photo').getBoundingClientRect();
          check(actions.top>=lead.bottom && (width>700?actions.top>=heroPhoto.bottom:heroPhoto.bottom<=lead.top),`Homepage at ${width}px keeps choices below the introduction and leads with the training photo on mobile`);
        }
        if(page==='camps.html') {
          const links=[...doc.querySelectorAll('.camp-chooser .camp-week-card a')];
          check(links.length===1 && links[0].getAttribute('href')==='contact.html?program=spring-camps#contact-inquiry' && links[0].getBoundingClientRect().height>=44,`Camps at ${width}px has one usable spring inquiry link`);
          check(links.every(el=>el.getBoundingClientRect().bottom<=755),`Camps at ${width}px shows the spring inquiry in the opening screen`);
          check(!doc.querySelector('.camp-overview,a[href*="boxing-camp-registration"],a[href*="christmas-camp-registration"]') && doc.querySelector('#spring-break-camps').textContent.includes('Registration is not open') && doc.querySelector('#school-day-off-camps').textContent.includes('supervised lunch break'),`Camps at ${width}px has no expired booking links and keeps school-day-off options`);
          check([...doc.querySelectorAll('.camp-week-card,.seasonal-feature')].every(el=>!frame.contentWindow.getComputedStyle(el,'::before').backgroundImage.includes('url(') && frame.contentWindow.getComputedStyle(el).backgroundImage==='none'),`Camp cards at ${width}px have solid surfaces without photography`);
        }
        if(page==='programs.html') {
          const youthCards=[...doc.querySelectorAll('#sessions .schedule-entry[data-session-day]:not([data-audience="adult"])')];
          const actions=youthCards.flatMap(card=>[...card.querySelectorAll('.schedule-direct-actions a')]);
          check(youthCards.length===4 && actions.length===8 && youthCards.every(card=>{
            const links=[...card.querySelectorAll('.schedule-direct-actions a')];
            return links.length===2 && links.every((link,index)=>{
              const url=new URL(link.href);
              return url.pathname.endsWith('/registration.html') && url.searchParams.get('sessionId')===card.dataset.sessionDay && url.searchParams.get('type')===['dropin','pass4'][index] && link.getClientRects().length && link.getBoundingClientRect().height>=48;
            });
          }),`Training at ${width}px shows direct drop-in and pass buttons on all four youth cards`);
          check(youthCards.every(card=>{const session=frame.contentWindow.StarTraining.getSession(card.dataset.sessionDay);return card.querySelector('[data-pass-value]').textContent==='Save '+frame.contentWindow.StarTraining.money(session.dropin*4-session.pass4)+' vs 4 drop-ins' && card.querySelector('.schedule-price').textContent.includes('4 consecutive sessions');}),`Training at ${width}px explains each pass saving against four catalog-priced drop-ins and its consecutive-session commitment`);
          const adultCard=doc.querySelector('#sessions #adult-women.schedule-entry[data-audience="adult"][data-session-day="tuesday"][data-session-location="fen-burdett"]');
          const adultLinks=adultCard?[...adultCard.querySelectorAll('.schedule-direct-actions a')]:[];
          const adultUrl=adultLinks.length===1?new URL(adultLinks[0].href):null;
          const capacity=frame.contentWindow.StarTraining.getSession('tuesday').capacity;
          const capacityLabel=capacity+' '+(capacity===1?'player':'players');
          check(adultCard?.querySelector('.schedule-price > span')?.textContent===capacityLabel+' maximum' && doc.querySelector('[data-tuesday-capacity]')?.textContent===capacityLabel,`Training at ${width}px gives the catalog capacity on the Tuesday card and in the booking information`);
          check(!!adultCard && adultCard.textContent.includes('9:30–11:00 AM') && adultCard.textContent.includes('Fen Burdett Stadium') && adultCard.textContent.includes('$20 drop-in') && !/18\+|\$0|4 consecutive sessions/.test(adultCard.textContent) && adultUrl?.pathname.endsWith('/registration.html') && adultUrl.searchParams.get('sessionId')==='tuesday' && adultUrl.searchParams.get('type')==='dropin' && adultLinks[0].getClientRects().length && adultLinks[0].getBoundingClientRect().height>=48 && !adultCard.querySelector('.session-capacity,a[href*="type=pass4"]'),`Training at ${width}px gives Tuesday women direct $20 drop-in registration without an 18+ restriction or an invented pass`);
          check([...doc.querySelectorAll('#sessions .schedule-entry')].length===5 && doc.querySelector('#sessions .schedule-entry:last-child')===adultCard && !doc.querySelector('[data-filter-panel],#schedule-results,#schedule-empty'),`Training at ${width}px shows all five sessions with women’s training last`);
          const cards=[...doc.querySelectorAll('#sessions .schedule-list > article')].map(el=>el.getBoundingClientRect());
          check(width>700 ? Math.abs(cards[0].top-cards[1].top)<2 && cards[1].left>cards[0].right && cards[2].top>=cards[0].bottom : cards[1].top>=cards[0].bottom,`Training at ${width}px uses two cards per desktop row and readable single cards on phones`);
          check(!doc.querySelector('details.schedule-entry,.session-share'),`Training at ${width}px has no registration disclosure or copy-link step`);
          check(!doc.querySelector('a[href="pro-d-camp-registration.html"]'),`Training at ${width}px omits the expired Pro-D signup`);
        }
        if(page==='pro-d-camp-registration.html' && !doc.getElementById('day-camp-closed').hidden){
          const currentCamps=doc.querySelector('#day-camp-closed a[href="camps.html"]').getBoundingClientRect();
          check(doc.querySelector('form').hidden && currentCamps.height>=44 && currentCamps.bottom<=740,`Archived Pro-D camp at ${width}px has a prominent link to current options and hides the expired form`);
        }else if(page==='christmas-camp-registration.html'){
          const nextCamp=doc.querySelector('#camp-closed a[href="camps.html#camp-weeks"]').getBoundingClientRect();
          check(!doc.querySelector('form') && nextCamp.height>=44 && nextCamp.bottom<=740,`Finished Week 1 camp at ${width}px has no booking form and a prominent link to upcoming camps`);
        }else if(doc.body.classList.contains('quick-flow') && width<=430){
          const form=doc.querySelector('form'),submit=form.querySelector('[type="submit"]');
          const privateForm=doc.body.classList.contains('private-registration');
          // Passes now show all four dated availability rows beside submit.
          const baseLimit=page.startsWith('registration.html') && page.includes('type=pass4')?(width<=420?950:850):page.includes('kind=dropin')?850:privateForm?740:(width<=420 && numeric.length?850:740);
          // The optional attendance-history question adds one row before submit.
          // Account for that row and its grid gap, and cap the added height.
          const history=form.querySelector('[name="Previously attended Star Soccer"]');
          const historyRow=history?.closest('label');
          const historyHeight=historyRow
            ? historyRow.getBoundingClientRect().height+(parseFloat(frame.contentWindow.getComputedStyle(form).rowGap)||0)
            : 0;
          if(history)check(historyHeight>0 && historyHeight<=100,`${page} at ${width}px keeps the optional attendance-history row within 100px`);
          // Count only the two optional rows displayed before submit on small screens.
          const timePreference=privateForm?form.querySelector('[name="Availability"]'):null;
          let timeRowHeight=0,coachRowHeight=0;
          if(privateForm){
            const choice=form.querySelector('#private-coach-choice');
            if(choice)coachRowHeight=choice.getBoundingClientRect().height+(parseFloat(frame.contentWindow.getComputedStyle(form).rowGap)||0);
            if(choice)check(coachRowHeight>0 && coachRowHeight<=108,`Private coaching at ${width}px keeps the optional coach selector compact`);
            const row=timePreference?.closest('label');
            timeRowHeight=row?row.getBoundingClientRect().height+(parseFloat(frame.contentWindow.getComputedStyle(form).rowGap)||0):0;
            check(timeRowHeight>0 && timeRowHeight<=90 && !timePreference.required && !timePreference.closest('details'),`Private coaching at ${width}px shows a compact, optional scheduling preference`);
            const expectedAction={private:'Request a training time',smallgroup:'Send small group inquiry',goalkeeping:'Send goalkeeping inquiry'}[form.dataset.privateFormat];
            check(submit.textContent===expectedAction && !form.querySelector('[data-optional-fields]').open,`Private coaching at ${width}px starts with the correct request and extra details collapsed`);
          }
          const limit=baseLimit+Math.min(historyHeight,100)+Math.min(Math.ceil(timeRowHeight),90)+Math.min(Math.ceil(coachRowHeight),100);
          const formStart=privateForm?doc.querySelector('#private-form').getBoundingClientRect().top:0;
          const submitDistance=()=>Math.round(submit.getBoundingClientRect().bottom-formStart);
          check(submitDistance()<=limit && submit.getBoundingClientRect().height>=48,`${page} at ${width}px keeps a large submit button within ${limit}px of its booking section (${submitDistance()}px)`);
          check([...form.querySelectorAll('[required]')].filter(el=>el.getClientRects().length).length<=4,`${page} starts with at most four essential inputs`);
        }
        if(doc.body.classList.contains('seasonal-registration') && doc.querySelector('form')){
          if(page.startsWith('registration.html') && page.includes('type=dropin')){
            const price=doc.querySelector('#quick-dropin-summary');
            const selectedSession=new URL(page,location.href).searchParams.get('sessionId'),amount=frame.contentWindow.StarTraining.money(frame.contentWindow.StarTraining.getSession(selectedSession).dropin);
            check(!price.hidden && price.textContent.includes(amount+' CAD') && price.getBoundingClientRect().bottom<doc.querySelector('#training-registration [type="submit"]').getBoundingClientRect().top,`${selectedSession} drop-in at ${width}px shows its catalog price and payment reassurance before registration`);
          }
          if(page.includes('kind=dropin')){
            const total=doc.querySelector('[data-camp-total]');
            check(total.getBoundingClientRect().right<=width && [...doc.querySelectorAll('.camp-day')].every(el=>el.getBoundingClientRect().width>=44 && el.getBoundingClientRect().height>=44),`Camp drop-in at ${width}px keeps the total readable and every day touch-friendly`);
          }
          const more=doc.querySelector('[data-optional-fields]');
          check(doc.querySelectorAll('form details').length===1 && !more.open && more.querySelector('summary').textContent==='Tell us more (optional)' && (more.nextElementSibling.matches('[type="submit"]') || (page.startsWith('registration.html') && more.nextElementSibling.id==='booking-dates' && doc.querySelector('#booking-dates').nextElementSibling.id==='family-total' && doc.querySelector('#family-total').nextElementSibling.matches('[type="submit"]'))) && !more.querySelector('[required]'),`${page} at ${width}px keeps optional details before the final date/total and registration controls`);
          const panel=doc.querySelector('.quick-panel').getBoundingClientRect(),info=doc.querySelector('.registration-info').getBoundingClientRect();
          check(info.width>0,`${page} at ${width}px shows its information card`);
          if(width>=900)check(panel.width>info.width*1.5 && info.left>=panel.right,`${page} at ${width}px gives the registration form more space beside the info card`);
          if(width<=430)check(info.top>=panel.bottom,`${page} at ${width}px keeps the form before the information card`);
          const theme=frame.contentWindow.getComputedStyle(doc.body).getPropertyValue('--registration-art');
          check(theme.includes(coachingInquiry || page.startsWith('registration.html') || page.startsWith('pro-d-camp')?'autumn-field':'winter-field'),`${page} at ${width}px uses its matching seasonal artwork`);
          const infoImages=[...doc.querySelectorAll('.registration-info img')];
          check(infoImages.every(img=>coachingInquiry && img.closest('[data-coach-profile]')) && frame.contentWindow.getComputedStyle(doc.querySelector('.registration-info')).backgroundColor==='rgb(16, 38, 61)',`${page} at ${width}px keeps its opaque information card free of unrelated imagery`);
          if(coachingInquiry){
            const form=doc.querySelector('#private-inquiry'),select=form.querySelector('[name="Preferred coach"]');
            if(form.dataset.privateFormat==='goalkeeping'){
              check(!select && form.querySelector('[data-coach-profile="valentinos"]').getClientRects().length,`Goalkeeping at ${width}px displays Valentinos as the assigned coach`);
            }else{
              const choice=select.closest('#private-coach-choice');
              const position=doc.querySelector('#private-estimate').nextElementSibling===choice && form.contains(choice);
              check(position && select.getClientRects().length && !select.closest('details'),`Private coaching at ${width}px shows its coach selector in the inquiry form`);
            }
            check(!form.querySelector('[name="Training format"],.private-format-picker') && parseFloat(doc.defaultView.getComputedStyle(form).rowGap)>=16,`Coaching inquiry at ${width}px has spaced fields and a fixed training format`);
            const rates=doc.querySelector('#coaching-rates');
            const rateSummary=rates.querySelector('summary');
            check(form.nextElementSibling===rates && !rates.open && rateSummary.getBoundingClientRect().height>=44,`Private coaching at ${width}px shows the rates disclosure below the form`);
            rateSummary.click();
            check(rates.open && rates.querySelector('table tbody').rows.length===6,`Private coaching at ${width}px can reveal every group rate`);
            rateSummary.click();
            const quote=doc.querySelector(width<=850?'#private-estimate':'#private-info-price');
            const price=quote.getBoundingClientRect();
            const expectedPrice=form.dataset.privateFormat==='smallgroup'?'$30':'$65';
            check(price.width>1 && quote.textContent.includes(expectedPrice),`Private coaching at ${width}px shows the initial estimate in the active layout`);
          }
          if(page.startsWith('registration.html') && page.includes('type=pass4')){
            const trigger=doc.querySelector('#pass-calendar-trigger'),picker=doc.querySelector('#pass-calendar');
            trigger.click();const r=picker.getBoundingClientRect();
            check(picker.open && doc.querySelector('#pass-start').hidden && r.left>=0 && r.right<=width && r.height<=716,`Pass calendar at ${width}px replaces the native picker and fits the screen`);
            check([...picker.querySelectorAll('.pass-calendar-day:not(:disabled)')].every(day=>new Date(day.dataset.date+'T12:00:00Z').getUTCDay()===3),`Pass calendar at ${width}px only offers Wednesday start dates`);
            picker.querySelector('.pass-calendar-cancel').click();
          }
        }
        if(page==='program-private-small-group.html'){
          const options=doc.querySelector('#training-options'),hero=doc.querySelector('.private-hero');
          const photo=hero.querySelector('img'),analysis=hero.querySelector('.private-primary');
          check(options.getBoundingClientRect().bottom<=hero.getBoundingClientRect().top && hero.querySelector('a[href="#training-options"]'),`Private coaching at ${width}px shows training options above the hero`);
          check(photo.naturalWidth>0 && photo.getBoundingClientRect().width>0 && analysis.getBoundingClientRect().height>=44 && analysis.getAttribute('href')==='match-analysis.html' && analysis.textContent==='Match Analysis',`Private coaching at ${width}px shows its training photo and links to Match Analysis`);
          check(!doc.querySelector('form') && doc.querySelectorAll('.private-lesson ol li').length===3,`Private coaching at ${width}px shows the first-session guide and sends inquiries to a separate page`);
        }
        if(doc.body.matches('.fall-programs-page,.winter-camps-page,.seasonal-registration')){
          const bg=frame.contentWindow.getComputedStyle(doc.body,'::before');
          const newPhoto=page==='programs.html'||page==='camps.html';
          check(bg.position==='fixed' && bg.backgroundImage.includes(newPhoto?'winter-2026/':'-field-') && !doc.querySelector('.fall-hero-art,.winter-hero-art'),`${page} at ${width}px uses one continuous seasonal page background`);
          const loaded=await photoResources(/(autumn|winter)-field-\d+\.(avif|webp)|winter-2026\/(?:training-player|training-wide|home-(?:mobile|wide))-\d+-winter\.(avif|webp)/);
          const expected=page==='programs.html'?'-'+(width<=700?'640':'1080')+'-winter.avif':page==='camps.html'?'-'+(width<=700?'800':'1200')+'-winter.avif':'-'+(width<=700?'800':'1600')+'.avif';
          check(loaded.length===1 && loaded[0].name.includes(expected),`${page} at ${width}px downloads one correctly sized seasonal photo without a duplicate preload (${loaded.map(r=>r.name).join(", ")})`);
        }
        if(page==='contact.html'){
          const more=doc.querySelector('[data-optional-fields]');
          check(!more.open && more.querySelector('summary').textContent==='Tell us more (optional)' && more.nextElementSibling.matches('[type="submit"]'),`Contact at ${width}px puts a collapsed Tell us more immediately before Send`);
          check(!more.querySelector('[required]') && more.querySelector('[name="Name"]') && more.querySelector('[name="Topic"]') && more.querySelector('[name="Referral source"]'),`Contact at ${width}px keeps name, topic and referral details optional`);
          const formCard=doc.querySelector('.quick-panel').getBoundingClientRect();
          const infoCard=doc.querySelector('.registration-info');
          const infoRect=infoCard.getBoundingClientRect();
          check(infoRect.width>0 && infoCard.textContent.includes('as soon as possible') && infoCard.querySelector('a[href="mailto:starsoccervancouver@gmail.com"]'),`Contact at ${width}px shows the response information card and verified email`);
          if(width>=900)check(infoRect.left>=formCard.right && formCard.width>infoRect.width*1.4,`Contact at ${width}px keeps the form wider than the right-hand guide`);
          if(width<=430)check(infoRect.top>=formCard.bottom,`Contact at ${width}px stacks the information card below the form`);
        }
        if(['contact.html','locations.html','methodology.html'].includes(page)){
          const bg=frame.contentWindow.getComputedStyle(doc.body,'::before');
          check(bg.position==='fixed' && bg.backgroundImage.includes('site-photos/'+(page==='contact.html'?'contact':page==='locations.html'?'locations':'approach')+'-'),`${page} at ${width}px has its distinct locally served full-page themed background`);
        }
        if(page==='methodology.html'){
          const nav=doc.querySelector('.method-restored-nav');
          const navStyle=frame.contentWindow.getComputedStyle(nav);
          check(navStyle.backgroundColor==='rgba(0, 0, 0, 0)' && navStyle.backgroundImage==='none' && navStyle.boxShadow==='none',`Our Approach at ${width}px has no solid bar behind the section links`);
          check([...nav.querySelectorAll('a')].every(link=>link.getBoundingClientRect().height>=44),`Our Approach at ${width}px keeps the links easy to tap`);
        }
        if(width<=430) {
          check(header.height<=78,`${page} at ${width}px keeps the mobile header compact`);
          const controls=[...doc.querySelectorAll('input:not([type="hidden"]),select,textarea')].filter(el=>el.getClientRects().length && !el.closest('[aria-hidden="true"]'));
          if(controls.length)check(controls.every(el=>parseFloat(frame.contentWindow.getComputedStyle(el).fontSize)>=16),`${page} at ${width}px uses readable 16px form controls`);
          if(page==='index.html') {
            check([...doc.querySelectorAll('.home-contact-column a')].every(el=>el.getBoundingClientRect().height>=44),`Footer links at ${width}px have 44px touch targets`);
          }
        }
      }
    }
    for(const width of [320,390]){
      const approach=await load('methodology.html',width);
      const exampleLink=approach.querySelector('#technical-feedback + section a');
      const analysis=await load(exampleLink.getAttribute('href'),width);
      const analysisLinks=[...analysis.querySelectorAll('.private-analysis a[href^="mailto:"]')];
      check(analysis.querySelector('#analysis-heading').getClientRects().length && analysisLinks.length===2 && analysisLinks.every(link=>link.getBoundingClientRect().height>=44),
        `The match example opens the separate page with both request options at ${width}px`);
    }
    let doc=await load('',320);
    check(doc.querySelector('h1')?.textContent === 'Soccer Lessons in Vancouver' && doc.querySelector('.site-header a[aria-label="Star Soccer home"]')?.getAttribute('href')==='/', 'Root home navigation serves the current homepage');
    const faq=doc.querySelector('.home-parent-faq details');
    faq.querySelector('summary').click();
    check(faq.open && faq.querySelector('p').getClientRects().length && [...faq.querySelectorAll('a')].every(link=>link.getAttribute('href')) && doc.documentElement.scrollWidth<=321,'Parent FAQ opens with working program links and fits a 320px screen');
    const valentinosInquiry=doc.querySelector('#coaching-team a[href*="coach=valentinos"]');
    doc=await load(valentinosInquiry.getAttribute('href'),320);
    check(doc.querySelector('#private-inquiry').elements.namedItem('Preferred coach').value==='valentinos' && doc.querySelector('[data-coach-profile="valentinos"]').getClientRects().length,'Valentinos’s homepage inquiry link selects him and shows his profile');
    for(const id of ['evan','owen','unknown']){
      doc=await load('private-coaching-inquiry.html?coach='+id,1024);
      const select=doc.querySelector('[name="Preferred coach"]');
      check(select.selectedOptions[0]?.textContent==='No preference' && doc.querySelector('.requested-coach').hidden && !doc.querySelector('[data-optional-fields]').open,`An inquiry link for ${id} starts at No preference with optional details closed`);
    }
    const coachSelect=doc.querySelector('[name="Preferred coach"]');
    check([...coachSelect.options].map(option=>option.value).join(',')===',valentinos,romeo','Private inquiries offer only No preference, Valentinos and Romeo');
    for(const id of ['valentinos','romeo','']){
      coachSelect.value=id;coachSelect.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
      const visible=[...doc.querySelectorAll('[data-coach-profile]')].filter(profile=>profile.getClientRects().length);
      const payload=new frame.contentWindow.FormData(coachSelect.form);
      check(payload.getAll('Preferred coach').length===1 && payload.get('Preferred coach')===id,'The inquiry contains exactly one coach preference for '+(id||'No preference'));
      if(!id){
        check(!visible.length && doc.querySelector('.requested-coach').hidden,'No preference clears the previously selected coach');
        continue;
      }
      const profile=visible[0];
      check(visible.length===1 && profile.dataset.coachProfile===id && profile.querySelector('h3').textContent.trim()===coachSelect.selectedOptions[0].textContent && profile.querySelector('p').textContent.trim(),'Selecting '+id+' displays only that coach’s name and training description');
      const portrait=profile?.querySelector('img'),initials=profile?.querySelector('.requested-coach-initials');
      if(portrait)await portrait.decode().catch(()=>{});
      check(id==='valentinos'?portrait?.naturalWidth>0:initials?.getClientRects().length && initials.textContent.trim()==='RD','Selecting '+id+' displays the verified portrait or that coach’s initials');
    }
    doc=await load('private-coaching-inquiry.html?coach=romeo',320);
    check(doc.querySelector('[data-coach-profile="romeo"]').getClientRects().length && !doc.querySelector('[data-optional-fields]').open,'Romeo’s direct link displays his profile with optional details closed');
    const linkedCoach=doc.querySelector('[name="Preferred coach"]');
    for(const width of [851,850]){
      frame.style.width=width+'px';
      await new Promise(resolve=>frame.contentWindow.requestAnimationFrame(()=>frame.contentWindow.requestAnimationFrame(resolve)));
      const choice=linkedCoach.closest('#private-coach-choice');
      const placed=doc.querySelector('#private-estimate').nextElementSibling===choice && linkedCoach.form.contains(choice);
      check(placed && linkedCoach.value==='romeo' && doc.querySelectorAll('[name="Preferred coach"]').length===1 && doc.querySelector('[data-coach-profile="romeo"]').getClientRects().length,`Resizing to ${width}px keeps the selected coach and profile in the visible selector`);
    }
    doc=await load('small-group-training-inquiry.html?coach=valentinos',320);
    const groupForm=doc.querySelector('#private-inquiry'),groupPlayers=groupForm.elements.namedItem('Players');
    check(groupForm.dataset.privateFormat==='smallgroup' && groupPlayers.value==='6' && groupPlayers.min==='6' && groupPlayers.max==='18' && groupForm.elements.namedItem('Preferred coach').value==='valentinos','Small group direct link restores the format, minimum headcount and coach');
    check(doc.querySelector('#private-estimate').textContent.includes('$180 total') && doc.querySelector('#private-summary-title').textContent==='Small Group Training','Small group starts with a clear whole-group total');
    groupPlayers.value='18';groupPlayers.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    const groupPlus=groupPlayers.closest('.ss-number-stepper').querySelector('[data-direction="1"]');
    check(groupPlayers.checkValidity() && groupPlus.disabled && doc.querySelector('#private-estimate').textContent.includes('$540 total'),'18 players is accepted and the stepper stops at the group limit');
    groupForm.elements.namedItem('email').value='test@example.invalid';groupForm.elements.namedItem('Youngest age').value='8';groupForm.elements.namedItem('Oldest age').value='9';
    let groupCalls=0,groupData;frame.contentWindow.fetch=async(url,options)=>{groupCalls++;groupData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    groupPlayers.value='19';groupPlayers.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));groupForm.requestSubmit();
    check(!groupPlayers.checkValidity() && groupCalls===0 && !doc.querySelector('#private-estimate').textContent.includes('$570'),'19 players cannot produce a quote or submit a group inquiry');
    groupPlayers.value='5';groupPlayers.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    check(!groupPlayers.checkValidity(),'Small group selection rejects headcounts below six');
    groupPlayers.value='18';groupPlayers.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    groupForm.requestSubmit();groupForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(groupCalls===1 && groupData.get('Training format')==='smallgroup' && groupData.get('Format')==='Small Group Training (6–18 players)' && groupData.get('Estimate CAD')==='30 per player; 540 group total' && groupData.get('Preferred coach')==='Valentinos Dinglis','Small group submits the category, exact quote and coach once');
    doc=await load('program-private-small-group.html',375);
    const trainingOptions=[...doc.querySelectorAll('.private-program-grid a[data-private-format]')].map(link=>({href:link.getAttribute('href'),format:link.dataset.privateFormat}));
    check(trainingOptions.length===3 && !doc.querySelector('form'),'The private coaching overview only shows the three training links');
    for(const {href,format} of trainingOptions){
      const destination=await load(href,375);
      const form=destination.querySelector('#private-inquiry');
      check(destination.location.pathname==='/'+inquiryRoutes[format] && form.dataset.privateFormat===format &&
        !form.querySelector('[name="Training format"],.private-format-picker') && form.querySelectorAll('[type="submit"]').length===1,
        `The ${format} card opens its dedicated inquiry without a format switcher`);
    }
    doc=await load('camps.html',320);
    for(const details of doc.querySelectorAll('.camp-card-details'))details.querySelector('summary').click();
    check([...doc.querySelectorAll('.camp-card-details')].every(el=>el.open && el.querySelector('ul').getClientRects().length) && doc.documentElement.scrollWidth<=321,'Both camp detail disclosures open without overflow at 320px');
    doc=await load('programs.html',320);
    const firstSessionTop=doc.querySelector('#sessions .schedule-entry').getBoundingClientRect().top;
    check(!doc.querySelector('[data-filter-panel],.weekly-training-photo,#session-finder-title') && firstSessionTop<=330,`Training starts with weekly registration cards and no filter, photo or finder heading (card begins at ${firstSessionTop}px)`);
    const publicCountUi='script[src^="session-counts.js"], .count-feed-note, .session-capacity';
    check(!doc.querySelector(publicCountUi),'Weekly Training does not show or fetch public player counts while paused');
    doc=await load('registration.html?sessionId=friday&type=dropin',320);
    check(!doc.querySelector(publicCountUi),'Youth registration does not show or fetch public player counts while paused');
    check(![...doc.querySelectorAll('input[type="date"]')].some(el=>el.getClientRects().length) && doc.querySelector('#booking-dates li').dataset.sessionDate===frame.contentWindow.StarTraining.nextDate(frame.contentWindow.StarTraining.getSession('friday')) && !doc.querySelector('[data-optional-fields]').open,'Weekly drop-in shows the upcoming date beside submission while extra questions stay optional');
    check([...doc.querySelector('form').querySelectorAll('[required]')].map(el=>el.name).sort().join(',')==='Experience,Player age,Player name,email','Weekly registration requires exactly child, age, email and experience');
    check(doc.querySelector('[data-training-info-option]').textContent==='Friday · Drop-in' && doc.querySelector('[data-training-info-price]').textContent==='$25 CAD' && doc.querySelector('[data-training-info-venue]').textContent==='Kitsilano Turf','Drop-in information card follows the selected session and approved price');
    check(formLabel(doc,'Player name').includes('Child’s name') && formLabel(doc,'email').includes('Parent email') && doc.querySelector('[name="Player age"]').min==='6' && doc.querySelector('[name="Player age"]').max==='12','Youth drop-in retains its child/parent labels and age eligibility');
    doc=await load('registration.html?sessionId=tuesday&type=dropin',320);
    const womenForm=doc.querySelector('#training-registration'),womenWindow=frame.contentWindow;
    check(/Player[’']s name/.test(formLabel(doc,'Player name')) && /Your email/.test(formLabel(doc,'email')) && !doc.querySelector('#booking-summary').textContent.includes('18+') && !doc.querySelector('[data-training-info-ages]').textContent.includes('18+'),'Tuesday registration uses player and self-contact language without an 18+ condition');
    check([...womenForm.querySelectorAll('[required]')].map(el=>el.name).sort().join(',')==='Experience,Player age,Player name,email' && !womenForm.elements.namedItem('Parent name').getClientRects().length,'Tuesday keeps four essentials without asking a self-registering player for a parent name');
    doc.querySelector('.family-add-player').click();
    check(/Player[’']s name/.test(doc.querySelector('.family-player [data-player-field="name"]').labels[0].textContent),'Additional Tuesday players use participant-appropriate labels');
    doc.querySelector('.family-remove-player').click();
    for(const [name,value] of [['email','participant@example.invalid'],['Player name','Fixture Participant'],['Player age','17'],['Experience','some']])womenForm.elements.namedItem(name).value=value;
    check(womenForm.reportValidity(),'Tuesday registration accepts a whole-number age under 18');
    let womenCalls=0,womenPayload,womenMethod,womenUrl;
    womenWindow.fetch=async(url,options)=>{womenCalls++;womenPayload=options.body;womenMethod=options.method;womenUrl=String(url);return {ok:true,json:async()=>({errors:[{message:'Fixture rejection'}]})};};
    womenForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(womenCalls===1 && womenMethod==='POST' && womenUrl==='https://formspree.io/f/testform' && womenPayload.get('Session ID')==='tuesday' && womenPayload.get('Location')==='Fen Burdett Stadium' && womenPayload.get('Price CAD')==='20' && womenPayload.get('Registration version')==='SS-WEEKLY-V2' && womenPayload.get('Requested option')==='Drop-in' && womenPayload.get('Player name')==='Fixture Participant' && womenPayload.get('Player age')==='17' && womenPayload.get('email')==='participant@example.invalid' && womenPayload.get('Experience')==='Some experience' && womenPayload.get('Parent name')==='' && !womenPayload.has('Pass start date'),'Tuesday sends the canonical $20 drop-in intake with the correct session, venue, player and self-contact details');
    check(!womenForm.hidden && doc.querySelector('#receipt').hidden && womenForm.elements.namedItem('Player name').value==='Fixture Participant','Tuesday service rejection keeps the form and never claims a booking');
    womenWindow.fetch=async(url,options)=>{womenCalls++;womenPayload=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    womenForm.requestSubmit();womenForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(womenCalls===2 && womenForm.hidden && !doc.querySelector('#receipt').hidden && doc.querySelector('#receipt h2').textContent.includes('received') && doc.querySelector('#receipt').textContent.includes('will check space') && doc.querySelector('#receipt').textContent.includes('$20 CAD requested total') && !/registration confirmed|marked present|payment received/i.test(doc.querySelector('#receipt').textContent),'Tuesday form acceptance acknowledges receipt pending coaching-team confirmation and blocks duplicate submissions');
    check(doc.documentElement.scrollWidth<=321,'Tuesday receipt fits a narrow phone');
    check(!doc.querySelector('.count-feed-note') && !doc.querySelector('#booking-dates .session-capacity'),'Women’s registration does not attach the unrelated youth availability feed');
    doc=await load('registration.html?sessionId=tuesday&type=pass4',320);
    check(doc.querySelector('#training-registration').hidden && !doc.querySelector('#registration-status').hidden,'Tuesday rejects an unsupported four-session pass link');
    doc=await load('programs.html?age=14&day=sunday&source=test#sessions');
    check(doc.querySelectorAll('.schedule-entry:not([hidden])').length===5 && doc.querySelector('[data-session-day="sunday"]').classList.contains('schedule-entry-target'),'Old filtered links highlight their day and leave every registration option visible');
    check(doc.querySelectorAll('.schedule-next').length===5 && [...doc.querySelectorAll('#sessions .schedule-entry')].every(row=>row.querySelector('.schedule-next')?.textContent==='Next: '+frame.contentWindow.StarTraining.prettyDate(frame.contentWindow.StarTraining.nextDate(frame.contentWindow.StarTraining.getSession(row.dataset.sessionDay)))),'All five weekly sessions show their catalog-derived next Vancouver date');
    doc=await load('programs.html?age=youth#sessions');
    check(doc.querySelectorAll('.schedule-entry:not([hidden])').length===5 && doc.querySelector('[data-session-day="wednesday"]').classList.contains('schedule-entry-target'),'Homepage youth link points to youth training without hiding other groups');
    frame.contentWindow.history.replaceState(null,'','programs.html?age=adult#sessions');
    frame.contentWindow.dispatchEvent(new frame.contentWindow.PopStateEvent('popstate'));
    check(doc.querySelector('#adult-women').classList.contains('schedule-entry-target') && doc.querySelectorAll('.schedule-entry:not([hidden])').length===5,'History navigation highlights adult training without filtering the schedule');
    const toggle=doc.querySelector('.mobile-nav-toggle');toggle.click();
    check(toggle.getAttribute('aria-label').toLowerCase().includes(toggle.textContent.toLowerCase()),'Navigation accessible name includes the visible button label');
    check(toggle.getAttribute('aria-expanded')==='true' && frame.contentWindow.getComputedStyle(doc.querySelector('nav')).display!=='none','Mobile menu opens');
    check([...doc.querySelectorAll('nav a')].every(el=>el.getBoundingClientRect().height>=44),'Expanded mobile menu links have 44px touch targets');
    doc.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(toggle.getAttribute('aria-expanded')==='false' && doc.activeElement===toggle,'Escape closes menu and returns focus');
    check(!doc.querySelector('.header-program-cta') && [...doc.querySelectorAll('nav a')].some(a=>a.getAttribute('href')==='programs.html'),'Navigation removes redundant session CTA and retains Weekly Training');
    for(const day of ['wednesday','thursday','friday','sunday']) {
      doc=await load('programs.html?day='+day,320);
      const row=doc.querySelector('[data-session-day="'+day+'"]'),links=[...row.querySelectorAll('.schedule-direct-actions a')];
      check(doc.querySelectorAll('.schedule-entry:not([hidden])').length===5 && row.classList.contains('schedule-entry-target') && links.length===2 && links.every(el=>el.getClientRects().length),'Shared '+day+' link shows both registration options immediately');
      check(links.every((el,i)=>{const u=new URL(el.href);return u.searchParams.get('sessionId')===day && u.searchParams.get('type')===['dropin','pass4'][i];}),'Direct '+day+' links select the correct group and registration type');
      check(doc.documentElement.scrollWidth<=doc.documentElement.clientWidth+1,day+' registration choices have no overflow at 320px');
    }
    doc=await load('programs.html?day=friday&age=8&email=private%40example.invalid#sessions',320);
    const fridayLinks=[...doc.querySelectorAll('[data-session-day="friday"] .schedule-direct-actions a')];
    check(fridayLinks.every(el=>!new URL(el.href).searchParams.has('email') && !new URL(el.href).searchParams.has('age')),'Registration links keep session and product without forwarding unrelated query values');
    doc=await load('contact.html?topic=adult-women',375);
    check(doc.querySelector('select[name="Topic"]')?.value==="Tuesday women's soccer" && doc.querySelector('select[name="Topic"]').closest('details')?.open,'Adult Tuesday enquiry preselects the correct contact topic');
    doc=await load('registration.html?sessionId=camp-u4-u6&type=dropin');
    check(doc.querySelector('#training-registration').hidden && doc.querySelector('#registration-status').textContent.includes('no longer available'),'Retired camp registration is rejected');
    for(const url of ['registration.html','registration.html?sessionId=retired','registration.html?sessionId=wednesday&type=retired']){
      doc=await load(url,320);
      const recovery=doc.querySelector('.quick-back a');
      check(doc.querySelector('h1').getClientRects().length && doc.querySelector('h1').textContent==='Choose a current session' && doc.querySelector('form').hidden && recovery.getClientRects().length && recovery.getAttribute('href')==='programs.html#sessions','A missing or invalid weekly session keeps its heading and link to current options: '+url);
    }
    frame.contentWindow.sessionStorage.removeItem('star-soccer-landing-v1');
    doc=await load('index.html?utm_source=local-guide&utm_medium=directory&utm_campaign=winter2026&email=private%40example.invalid');
    const campaignPreview=new frame.contentWindow.FormData();
    frame.contentWindow.StarCampaignSource.append(campaignPreview);
    check(campaignPreview.get('Campaign source (URL tag)')==='local-guide' && campaignPreview.get('Campaign medium (URL tag)')==='directory' && campaignPreview.get('Campaign name (URL tag)')==='winter2026' && campaignPreview.get('Landing page path')==='/index.html' && [...campaignPreview].length===4,'Landing page retains only explicit campaign labels and the public path without forwarding unrelated personal URL values');
    doc=await load('registration.html?sessionId=wednesday&type=pass4');
    check(doc.querySelector('#quick-dropin-summary').hidden,'Pass registration uses its existing pass summary without a second drop-in price');
    const win=frame.contentWindow,form=doc.querySelector('form');
    check(!form.elements.namedItem('Start date') && !form.elements.namedItem('Parent name').required && !form.elements.namedItem('Referral source').required,'Pass keeps extra context optional and the chosen start date separate');
    const passPlan=frame.contentWindow.StarWeeklySignup.passPlan('wednesday');
    check(!doc.querySelector('#quick-pass-summary').hidden && doc.querySelector('#pass-price').textContent.includes('$95') && doc.querySelector('#pass-start').value===passPlan.start && doc.querySelector('#pass-end').textContent===frame.contentWindow.StarTraining.prettyDate(passPlan.end),'Pass preview shows the approved total, upcoming start and fourth-session end');
    check(doc.querySelector('#pass-saving').textContent==='· Save $25 vs 4 drop-ins' && doc.querySelector('[data-training-info-price-label]').textContent.includes('four consecutive scheduled dates'),'Wednesday pass explains its catalog-derived saving and scheduled-date commitment');
    check(doc.querySelector('.booking-follow-up').textContent.includes('Session approaching without a confirmation?') && doc.querySelector('.booking-follow-up a').getAttribute('href')==='contact.html','Registration provides a contact route if the session approaches without confirmation');
    const changedStart=frame.contentWindow.StarTraining.addDays(passPlan.start,7);
    const calendarTrigger=doc.querySelector('#pass-calendar-trigger'),picker=doc.querySelector('#pass-calendar');
    calendarTrigger.click();
    if(!picker.querySelector('[data-date="'+changedStart+'"]'))picker.querySelector('.pass-calendar-arrow[aria-label="Next month"]').click();
    picker.querySelector('[data-date="'+changedStart+'"]').click();
    for(let i=0;i<100 && (picker.open || doc.querySelector('#pass-start').value!==changedStart || doc.activeElement!==calendarTrigger || calendarTrigger.getAttribute('aria-expanded')!=='false');i++)await new Promise(resolve=>setTimeout(resolve,10));
    check(!picker.open && doc.querySelector('#pass-start').value===changedStart && doc.activeElement===calendarTrigger && calendarTrigger.getAttribute('aria-expanded')==='false','Choosing a calendar day saves the date, closes the panel and returns focus');
    const chosenPassPlan=frame.contentWindow.StarWeeklySignup.passPlan('wednesday',changedStart);
    check(doc.querySelector('#pass-end').textContent===frame.contentWindow.StarTraining.prettyDate(chosenPassPlan.end),'Changing the start on the form updates the fourth-session end immediately');
    check(doc.querySelector('[data-training-info-date]').textContent===frame.contentWindow.StarTraining.prettyDate(chosenPassPlan.start) && doc.querySelector('[data-training-info-end]').textContent===frame.contentWindow.StarTraining.prettyDate(chosenPassPlan.end),'Pass information card updates both dates when the parent changes the start');
    calendarTrigger.click();
    doc.activeElement.dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    check(doc.activeElement.dataset.date===win.StarTraining.addDays(changedStart,7),'Calendar arrow keys move focus between eligible training dates across months');
    picker.dispatchEvent(new win.Event('cancel',{cancelable:true}));
    await new Promise(resolve=>setTimeout(resolve,20));
    check(!picker.open && doc.querySelector('#pass-start').value===changedStart && doc.activeElement===calendarTrigger,'Cancelling keyboard selection preserves the selected start date and restores focus');
    for(const [name,value] of [['email','test@example.invalid'],['Player name','Test Player'],['Player age','12'],['Experience','some']])form.elements.namedItem(name).value=value;
    form.querySelector('[data-optional-fields] summary').click();
    for(const [name,value] of [['Parent name','Example Parent'],['Notes','Working on confidence'],['Referral source','community']])form.elements.namedItem(name).value=value;
    let calls=0,receivedData,firstReference;
    win.fetch=async(url,options)=>{calls++;receivedData=options.body;firstReference=receivedData.get('Client reference');return {ok:true,json:async()=>({errors:[{message:'Fixture rejection'}]})};};
    form.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(calls===1 && doc.querySelector('#receipt').hidden && !form.hidden && form.elements.namedItem('Player name').value==='Test Player','Service rejection retains entries and cannot show a receipt');
    check(receivedData.get('Parent name')==='Example Parent' && receivedData.get('Notes')==='Working on confidence' && receivedData.get('Referral source')==='School / community','Weekly registration preserves optional parent, coach note and referral context');
    check(receivedData.get('Campaign source (URL tag)')==='local-guide' && receivedData.get('Campaign medium (URL tag)')==='directory' && receivedData.get('Campaign name (URL tag)')==='winter2026' && receivedData.get('Referral source')==='School / community','A campaign landing followed by weekly registration carries attribution separately from the parent-reported referral');
    check(receivedData.get('Experience')==='Some experience' && receivedData.get('Registration version')==='SS-PASS-V1' && receivedData.get('Requested option')==='Four-session pass' && receivedData.get('Covered dates')===chosenPassPlan.dates.join(', ') && receivedData.get('Price CAD')==='95' && receivedData.get('Expected end date')===chosenPassPlan.end && receivedData.get('Pass start date')===changedStart && receivedData.get('Pass start choice')==='Selected date','Pass payload carries the quoted four dates and correct price for authoritative intake validation');
    const recovery=doc.querySelector('.registration-recovery a'),help=new URL(recovery.href),helpBody=help.searchParams.get('body');
    const recoveryDetails=doc.querySelector('.registration-recovery textarea').value;
    check(help.protocol==='mailto:' && help.pathname==='starsoccervancouver@gmail.com' && recoveryDetails.includes(firstReference) && recoveryDetails.includes('Test Player') && recoveryDetails.includes('test@example.invalid') && (!helpBody || helpBody===recoveryDetails),'Failure recovery preserves all entered details for a parent-controlled email or copy');
    win.fetch=async(url,options)=>{calls++;receivedData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    form.requestSubmit();form.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(calls===2 && form.hidden && !doc.querySelector('#receipt').hidden,'Accepted registration shows receipt and blocks duplicate submission');
    check(receivedData.get('Client reference')===firstReference && doc.querySelector('.registration-recovery').hidden,'Retries keep the same reference and hide stale recovery on acceptance');
    check(doc.querySelector('#receipt').textContent.includes('pass confirmation') && doc.querySelector('#receipt').textContent.includes('payment') && doc.querySelector('#receipt').textContent.includes('$95') && doc.querySelector('#receipt').textContent.includes('4th session'),'Pass receipt preserves price and expected dates with email/payment follow-up');
    const confirmationHelp=new URL(doc.querySelector('#receipt a[href^="mailto:"]').href);
    check(doc.querySelector('#receipt').textContent.includes('Session approaching without a confirmation?') && confirmationHelp.searchParams.get('body').includes(firstReference) && !confirmationHelp.href.includes('Test%20Player') && !confirmationHelp.href.includes('test%40example.invalid'),'Receipt follow-up uses the booking reference without sending personal form entries in the link');
    check(doc.documentElement.scrollWidth<=doc.documentElement.clientWidth+1,'Weekly receipt fits a narrow phone');
    doc=await load('registration.html?sessionId=friday&type=pass4',320);
    check(doc.querySelector('#pass-saving').textContent==='· Save $20 vs 4 drop-ins','Friday pass computes its separate $20 saving from its own catalog rates');
    const rolloverWindow=frame.contentWindow,rolloverForm=doc.querySelector('#training-registration'),rolloverTraining=rolloverWindow.StarTraining,rolloverSession=rolloverTraining.getSession('friday'),originalDate=rolloverWindow.Date;
    const displayedStart=doc.querySelector('#pass-start').value,scanStart=originalDate.parse(displayedStart+'T00:00:00Z');let cutoff=null;
    for(let minute=0;minute<48*60;minute++){
      const instant=scanStart+minute*60000,clock=rolloverTraining.localClock(new originalDate(instant));
      if(clock.date===displayedStart&&clock.minutes===rolloverSession.startMinutes){cutoff=instant;break;}
    }
    if(cutoff===null)throw new Error('Could not locate Vancouver session cutoff for rollover test');
    let controlledNow=cutoff-60000;
    rolloverWindow.Date=class extends originalDate{constructor(...args){super(...(args.length?args:[controlledNow]));}static now(){return controlledNow;}};
    check(rolloverTraining.nextDate(rolloverSession)===displayedStart,'Controlled clock starts before the displayed pass start cutoff');
    for(const [name,value] of [['email','rollover@example.invalid'],['Player name','Test Player'],['Player age','8'],['Experience','new']])rolloverForm.elements.namedItem(name).value=value;
    let rolloverCalls=0,rolloverPayload;rolloverWindow.fetch=async(url,options)=>{rolloverCalls++;rolloverPayload=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    controlledNow=cutoff;
    rolloverForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    const updatedStart=rolloverTraining.nextDate(rolloverSession),updatedPlan=rolloverWindow.StarWeeklySignup.passPlan('friday');
    check(rolloverCalls===0 && !rolloverForm.hidden && updatedStart!==displayedStart && doc.querySelector('#pass-start').value===updatedStart && doc.querySelector('#registration-status').textContent.includes('Review the four updated dates'),'Crossing the default pass cutoff updates dates and requires review without sending a request');
    check([...doc.querySelectorAll('#booking-dates li')].map(el=>el.dataset.sessionDate).join(', ')===updatedPlan.dates.join(', ') && doc.querySelector('#pass-end').textContent===rolloverTraining.prettyDate(updatedPlan.end),'All four visible pass dates and the fourth-session end update after rollover');
    rolloverForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(rolloverCalls===1 && rolloverForm.hidden && rolloverPayload.get('Pass start date')===updatedStart && rolloverPayload.get('Covered dates')===updatedPlan.dates.join(', '),'A second deliberate submission sends the reviewed four-date pass exactly once');
    rolloverWindow.Date=originalDate;
    doc=await load('registration.html?sessionId=friday&type=dropin',320);
    const siblingForm=doc.querySelector('#training-registration'),siblingWindow=frame.contentWindow;
    for(const [name,value] of [['email','family@example.invalid'],['Player name','Alex Example'],['Player age','8'],['Experience','new']])siblingForm.elements.namedItem(name).value=value;
    doc.querySelector('.family-add-player').click();
    const extra=doc.querySelector('.family-player');
    extra.querySelector('[data-player-field="name"]').value='Alex Example';extra.querySelector('[data-player-field="age"]').value='9';extra.querySelector('select').value='some';
    siblingForm.dispatchEvent(new siblingWindow.Event('submit',{bubbles:true,cancelable:true}));
    check(!extra.querySelector('[data-player-field="name"]').validity.valid,'Duplicate sibling names are rejected to keep player identities separate');
    siblingForm.elements.namedItem('Player name').value='Sam Example';siblingForm.elements.namedItem('Player name').dispatchEvent(new siblingWindow.Event('input',{bubbles:true}));
    check(extra.querySelector('[data-player-field="name"]').validity.valid,'Editing the first player clears stale duplicate-name errors on a sibling');
    check(doc.querySelector('#family-total').textContent.includes('$50') && doc.documentElement.scrollWidth<=321,'Sibling form shows the two-player total and fits a narrow phone');
    const siblingPayloads=[];siblingWindow.fetch=async(url,options)=>{siblingPayloads.push(options.body);return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    siblingForm.requestSubmit();siblingForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,50));
    check(siblingPayloads.length===2 && siblingPayloads[0].get('Player name')==='Sam Example' && siblingPayloads[1].get('Player name')==='Alex Example' && siblingPayloads[1].get('Experience')==='Some experience','One family action sends exactly one canonical registration per child');
    check(siblingPayloads[0].get('Client reference')!==siblingPayloads[1].get('Client reference') && siblingPayloads[0].get('Family reference')===siblingPayloads[1].get('Family reference') && siblingPayloads.every(p=>p.get('Price CAD')==='25'&&p.get('Family requested total CAD')==='50'),'Sibling requests retain unique references, a shared family reference and independent prices');
    check(siblingForm.hidden && doc.querySelector('#receipt').textContent.includes('Sam Example') && doc.querySelector('#receipt').textContent.includes('Alex Example'),'Successful family receipt names each received request without claiming reserved places');
    doc=await load('registration.html?sessionId=friday&type=dropin',320);
    const partialForm=doc.querySelector('#training-registration'),partialWindow=frame.contentWindow;
    for(const [name,value] of [['email','family@example.invalid'],['Player name','Alex Example'],['Player age','8'],['Experience','new']])partialForm.elements.namedItem(name).value=value;
    doc.querySelector('.family-add-player').click();const partialExtra=doc.querySelector('.family-player');partialExtra.querySelector('[data-player-field="name"]').value='Sam Example';partialExtra.querySelector('[data-player-field="age"]').value='9';partialExtra.querySelector('select').value='some';
    let partialCalls=0;partialWindow.fetch=async()=>{partialCalls++;if(partialCalls===2)throw new TypeError('Offline');return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    partialForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,50));
    check(partialCalls===2 && partialForm.querySelector('[type="submit"]').disabled && partialForm.elements.namedItem('email').disabled && doc.querySelector('#receipt').hidden,'Partial family acceptance freezes the form and prevents resending the received child');
    check(doc.querySelector('.registration-recovery').textContent.includes('Alex Example — request received') && doc.querySelector('.registration-recovery').textContent.includes('Sam Example — receipt not confirmed'),'Partial family submission reports each child’s actual submission state');
    for(const page of ['registration.html?sessionId=friday&type=dropin','boxing-camp-registration.html']) {
      doc=await load(page,320);
      const familyForm=doc.querySelector('#training-registration,#camp-registration'),familyWindow=frame.contentWindow;
      for(const [name,value] of [['email','family@example.invalid'],['Player name','Alex Example'],['Player age','8'],['Experience','new']])if(familyForm.elements.namedItem(name))familyForm.elements.namedItem(name).value=value;
      for(let i=0;i<2;i++){
        doc.querySelector('.family-add-player').click();
        const player=doc.querySelector('.family-player:last-child');
        player.querySelector('[data-player-field="name"]').value='Sam Example';player.querySelector('[data-player-field="age"]').value='9';
        if(player.querySelector('select'))player.querySelector('select').value='some';
      }
      const remaining=doc.querySelector('.family-player:last-child'),payloads=[];
      familyWindow.fetch=async(url,options)=>{payloads.push(Object.fromEntries(options.body.entries()));return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
      familyForm.requestSubmit();
      check(payloads.length===0 && !remaining.querySelector('[data-player-field="name"]').validity.valid,page+' blocks duplicate additional players');
      doc.querySelector('.family-remove-player').click();
      check(remaining.querySelector('[data-player-field="name"]').validity.valid,page+' clears a duplicate-name error when the other duplicate is removed');
      familyForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,50));
      check(payloads.length===2 && payloads.map(p=>p['Player name']).join(',')==='Alex Example,Sam Example' && familyForm.hidden,page+' submits the corrected family without requiring another name edit');
    }
    doc=await load('private-coaching-inquiry.html?coach=romeo',1024);
    check(doc.querySelector('[name="Preferred coach"]').value==='romeo','Coach preference survives the inquiry link');
    check(doc.querySelector('[name="Referral source"]') && !doc.querySelector('[name="Referral source"]').required,'Private inquiry also offers optional referral source');
    const players=doc.querySelector('[name="Players"]'),stepper=players.closest('.ss-number-stepper');
    const minus=stepper.querySelector('[data-direction="-1"]'),plus=stepper.querySelector('[data-direction="1"]');
    let stepperSubmits=0;doc.querySelector('#private-inquiry').addEventListener('submit',()=>stepperSubmits++);
    check(players.value==='1' && minus.disabled,'Private player control starts at one with decrement disabled');
    const singleAge=doc.querySelector('[name="Youngest age"]'),hiddenOldest=doc.querySelector('[name="Oldest age"]');
    check(singleAge.value==='' && !singleAge.checkValidity() && singleAge.min==='5' && hiddenOldest.disabled && !hiddenOldest.required && !hiddenOldest.getClientRects().length && doc.querySelector('#private-age-label').textContent==='Player age','One player requires an explicit age and shows only one required age ticker');
    singleAge.value='4';singleAge.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    check(!singleAge.checkValidity(),'The player age cannot be below five');
    singleAge.value='5';singleAge.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    check(singleAge.closest('.ss-number-stepper').querySelector('[data-direction="-1"]').disabled,'Age ticker decrement stops at five');
    plus.click();
    check(!hiddenOldest.disabled && hiddenOldest.required && hiddenOldest.getClientRects().length && doc.querySelector('#private-age-label').textContent==='Youngest age','Adding a second player reveals the age range');
    check(players.value==='2' && doc.querySelector('#private-estimate').textContent.includes('$55 per player') && doc.querySelector('#private-info-price').textContent==='$55 CAD' && doc.querySelector('#private-info-total').textContent.includes('$110'),'Increasing players updates the actual form calculator and sidebar');
    minus.click();
    check(hiddenOldest.disabled && !hiddenOldest.getClientRects().length && singleAge.getAttribute('aria-label')==='Player age','Returning to one player hides the upper age and restores its accessible label');
    check(players.value==='1' && minus.disabled && doc.querySelector('#private-info-price').textContent==='$65 CAD' && stepperSubmits===0,'Decreasing players respects the minimum, refreshes the quote and never submits');
    players.value='2';players.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    const duration=doc.querySelector('[name="Minutes"]');duration.value='120';duration.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    check(doc.querySelector('#private-estimate').textContent.includes('$110 per player') && doc.querySelector('#private-estimate').textContent.includes('$220 total'),'Private two-hour quote preserves a consistent hourly rate');
    const privateForm=doc.querySelector('#private-inquiry');privateForm.elements.namedItem('email').value='test@example.invalid';privateForm.elements.namedItem('Youngest age').value='8';privateForm.elements.namedItem('Oldest age').value='9';
    let privateCalls=0,privateData;frame.contentWindow.fetch=async(url,options)=>{privateCalls++;privateData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    const youngest=privateForm.elements.namedItem('Youngest age'),oldest=privateForm.elements.namedItem('Oldest age');
    const editAge=(el,value)=>{el.value=value;el.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));};
    check(youngest.type==='number' && oldest.type==='number' && !privateForm.elements.namedItem('Player ages') && youngest.closest('.ss-number-stepper') && oldest.closest('.ss-number-stepper'),'Age range replaces the comma-separated text box with two tickers');
    editAge(oldest,'7');privateForm.requestSubmit();
    check(privateCalls===0 && !oldest.checkValidity(),'An inverted age range blocks submission');
    editAge(youngest,'6');
    check(oldest.checkValidity(),'Changing the youngest age clears a previously inverted range');
    editAge(youngest,'8');editAge(oldest,'9');
    oldest.closest('.ss-number-stepper').querySelector('[data-direction="-1"]').click();
    check(oldest.value==='8' && oldest.min==='8' && oldest.closest('.ss-number-stepper').querySelector('[data-direction="-1"]').disabled,'Oldest age ticker cannot step below the youngest age');
    editAge(oldest,'9');
    oldest.closest('.ss-number-stepper').querySelector('[data-direction="1"]').click();
    check(oldest.value==='10' && privateCalls===0,'Age ticker advances the upper end without submitting');
    editAge(oldest,'99');
    check(oldest.closest('.ss-number-stepper').querySelector('[data-direction="1"]').disabled,'Oldest-age ticker stops at its maximum');
    editAge(youngest,'8.5');privateForm.requestSubmit();
    check(!youngest.checkValidity() && privateCalls===0,'Fractional ages cannot be submitted');
    editAge(youngest,'8');editAge(oldest,'9');
    privateForm.requestSubmit();
    check(privateForm.elements.namedItem('Preferred coach').disabled,'Sending an inquiry also locks the coach selector');
    privateForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(privateCalls===1 && privateData.get('Player ages')==='8–9 years' && !privateData.has('Youngest age') && privateData.get('Preferred coach')==='Romeo Dinglis' && privateData.get('Estimate CAD').includes('220') && privateData.get('Format')==='Private Training (1–5 players)' && doc.querySelector('[data-feedback]').textContent.includes('coaching inquiry was submitted'),'Private inquiry accepts essential details without a parent name or availability and preserves coach and quote');
    check(privateData.get('Campaign source (URL tag)')==='local-guide','Private inquiry includes the same valid campaign context after navigation');
    doc=await load('private-coaching-inquiry.html',320);
    const soloForm=doc.querySelector('#private-inquiry');soloForm.elements.namedItem('email').value='test@example.invalid';soloForm.elements.namedItem('Youngest age').value='7';soloForm.elements.namedItem('Oldest age').value='6';
    let soloData;frame.contentWindow.fetch=async(url,options)=>{soloData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    soloForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(soloData?.get('Player ages')==='7 years' && soloData.get('Players')==='1' && soloData.get('Estimate CAD')==='65 per player; 65 group total','Solo inquiry submits one age without requiring or using an oldest age');
    doc=await load('camps.html',320);
    const spring=doc.querySelector('#spring-break-camps');
    check(!doc.querySelector('form,a[href*="boxing-camp-registration"],a[href*="christmas-camp-registration"]') && spring.querySelector('a[href="contact.html?program=spring-camps#contact-inquiry"]').textContent==='Inquire about Spring Break','Spring is inquiry-only and expired camps have no booking links');
    check(spring.textContent.includes('Registration is not open') && spring.textContent.includes('not a booking or reservation') && !spring.querySelector('dl,.camp-week-prices'),'Spring inquiry does not promise a booking, date or price');
    const school=doc.querySelector('#school-day-off-camps');
    check(school && school.textContent.includes('February 11–12, 2027') && ['100 CAD','170 CAD','60 CAD'].every(price=>school.textContent.includes(price)) && school.querySelector('a[href="school-day-off-camp-registration.html"]'),'School Day Off Camps show both confirmed dates, all three prices and a direct registration route');
    doc=await load('contact.html?program=school-day-off#contact-inquiry',375);
    check(doc.querySelector('[name="Topic"]').value==='School Day Off Camps' && doc.querySelector('[name="Message"]').placeholder.includes('Feb 11'),'School day off inquiry opens the correct topic and prompts for date/option');
    doc=await load('contact.html?program=spring-camps#contact-inquiry',375);
    check(doc.querySelector('[name="Topic"]').value==='Spring break camps' && !doc.querySelector('[name="Message"]').value,'Spring inquiry opens the correct contact topic without reserving a place');
    await load('camps.html?utm_source=instagram&utm_medium=paid_social&utm_campaign=120253419683900380_120253419683920380&utm_content=instagram_winter_camp');
    doc=await load('boxing-camp-registration.html',320);
    const camp=doc.querySelector('#camp-registration'),campWin=frame.contentWindow;
    const age=camp.elements.namedItem('Player age'),ageStepper=age.closest('.ss-number-stepper');
    check(age.value==='' && !age.checkValidity(),'Camp age stays blank and required until the family chooses it');
    ageStepper.querySelector('[data-direction="1"]').click();
    check(age.value==='5' && ageStepper.querySelector('[data-direction="-1"]').disabled,'An explicit age increase starts at the approved minimum');
    age.value='14';age.dispatchEvent(new campWin.Event('input',{bubbles:true}));
    check(ageStepper.querySelector('[data-direction="1"]').disabled,'Camp age increase disables at the maximum');
    age.value='15';age.dispatchEvent(new campWin.Event('input',{bubbles:true}));
    check(!age.checkValidity(),'Direct age entry still enforces the native maximum');
    age.value='';age.dispatchEvent(new campWin.Event('input',{bubbles:true}));
    check(doc.querySelector('[data-camp-price]').textContent==='$185 CAD' && doc.querySelectorAll('#camp-dates li').length===5,'Week 2 package is $185 and includes all five dates');
    check(doc.querySelector('#camp-booking-title').textContent==='Winter Camp — Week 2' && doc.querySelector('[data-camp-standard]').textContent==='$250' && doc.querySelector('[data-camp-saving]').textContent==='$65','Week 2 registration has the numbered camp name and $65 savings');
    const setCamp=(name,value)=>{const el=camp.elements.namedItem(name);el.value=value;el.dispatchEvent(new campWin.Event('change',{bubbles:true}));};
    setCamp('Daily session','both');
    check(doc.querySelector('[data-camp-price]').textContent==='$315 CAD' && doc.querySelector('[data-camp-total]').textContent==='$315 CAD' && camp.querySelector('[name="Booking option"]:checked').value==='week','Camp registration defaults to the weekly package, with both sessions at $315');
    check(doc.querySelector('[data-camp-standard]').textContent==='$370' && doc.querySelector('[data-camp-saving]').textContent==='$55','Camp full-day bundle saves $55 against two $185 half-day weeks');
    check(doc.querySelector('[data-camp-info-price]').textContent==='$315 CAD' && doc.querySelector('[data-camp-info-savings]').textContent==='Morning + afternoon separately: $370 · Save $55' && doc.querySelector('[data-camp-info-time]').textContent.includes('12:30–3:30 PM') && doc.querySelector('[data-camp-info-lunch]').textContent.includes('noon–12:30'),'Camp information card stays synchronized with both-session price, savings, times and lunch');
    check(doc.querySelector('[data-quick-camp-time]').textContent.includes('12:30–3:30 PM') && doc.querySelector('[data-quick-camp-time]').textContent.includes('Supervised lunch included'),'Both-session choice shows the full times and lunch supervision outside the dropdown');
    check(camp.elements.namedItem('Player age').min==='5' && camp.elements.namedItem('Player age').max==='14','Camp form uses the approved ages 5–14');
    for(const [name,value] of [['email','test@example.invalid'],['Player name','Test Player'],['Player age','5'],['Referral source','referral']])camp.elements.namedItem(name).value=value;
    let campCalls=0,campData,campReference;
    campWin.fetch=async(url,options)=>{campCalls++;campData=options.body;campReference=campData.get('Client reference');return {ok:true,json:async()=>({errors:[{message:'Fixture rejection'}]})};};
    camp.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(campCalls===1 && !camp.hidden && doc.querySelector('#camp-receipt').hidden && camp.elements.namedItem('Player name').value==='Test Player','Rejected camp submission retains parent entries and cannot show a receipt');
    check(campData.get('Price CAD')==='315' && campData.get('Covered dates').split(', ').length===5 && campData.get('Camp session keys').split('; ').length===10 && campData.get('Referral source')==='Family / friend' && campData.get('Registration version')==='SS-CAMP-V2' && campData.get('Camp week ID')==='boxing' && campData.get('Camp slot')==='both','Camp registration carries validated package keys, intake version, price and optional attribution');
    check(campData.get('Campaign name (URL tag)')==='120253419683900380_120253419683920380' && campData.get('Original traffic source')==='Paid' && campData.get('Visit ID') && campData.get('Referral source')==='Family / friend','Camp registration carries the campaign without overwriting the parent-reported referral');
    campWin.fetch=async(url,options)=>{campCalls++;campData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    camp.requestSubmit();camp.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(campCalls===2 && camp.hidden && !doc.querySelector('#camp-receipt').hidden && campData.get('Client reference')===campReference,'Accepted camp request shows a receipt and blocks duplicate submissions with one reference');
    check(doc.querySelector('#camp-receipt').textContent.includes('$315 CAD') && doc.querySelector('#camp-receipt').textContent.includes('noon–12:30 included') && doc.documentElement.scrollWidth<=321,'Package receipt keeps the correct charge and lunch details readable at 320px');
    await load('camps.html?utm_source=facebook&utm_medium=paid_social&utm_campaign=120253402540120380_120253402540130380&utm_content=facebook_winter_camp');
    doc=await load('boxing-camp-registration.html?kind=dropin',390);
    const dropForm=doc.querySelector('#camp-registration'),dropWin=frame.contentWindow;
    check(!doc.querySelector('[data-camp-day-picker]').hidden && doc.querySelector('[data-camp-total]').textContent==='Choose days' && dropForm.querySelector('[type=submit]').disabled,'Drop-in link opens the day picker and requires an explicit day');
    check([...dropForm.querySelectorAll('.camp-day')].every(el=>el.getBoundingClientRect().height>=44 && el.getBoundingClientRect().width>=44) && [...dropForm.querySelectorAll('[name="Camp days"]')].every(el=>el.getAttribute('aria-label').includes(el.value.slice(0,4))),'Compact day choices retain full dated accessible names and large touch targets');
    for(const date of ['2026-12-28','2026-12-30','2027-01-01'])dropForm.querySelector('[name="Camp days"][value="'+date+'"]').click();
    check(doc.querySelector('[data-camp-total]').textContent==='$180 CAD' && doc.querySelectorAll('#camp-dates li').length===3 && doc.querySelector('[data-camp-discount]').hidden,'Three drop-in days including New Year’s Day total $180');
    dropForm.elements.namedItem('Daily session').value='both';dropForm.elements.namedItem('Daily session').dispatchEvent(new dropWin.Event('change',{bubbles:true}));
    check(doc.querySelector('[data-camp-total]').textContent==='$360 CAD' && doc.querySelector('[data-camp-lunch]').textContent.includes('Supervised lunch included') && doc.documentElement.scrollWidth<=391,'Both-session drop-ins double the paid total and stay readable on mobile');
    check([...dropForm.querySelectorAll('.camp-day')].every(el=>el.querySelector('small').textContent==='$120'),'Day labels show the full-day price including New Year’s Day');
    for(const [name,value] of [['email','test@example.invalid'],['Player name','Test Player'],['Player age','8']])dropForm.elements.namedItem(name).value=value;
    let dropCalls=0,dropData;dropWin.fetch=async(url,options)=>{dropCalls++;dropData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    dropForm.requestSubmit();dropForm.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(dropData.get('Original traffic source')==='Paid' && dropData.get('Campaign name (URL tag)')==='120253402540120380_120253402540130380' && dropData.get('Visit ID') && dropData.get('Visit ID')!==campData.get('Visit ID'),'A new Facebook click starts its own paid drop-in visit');
    check(dropCalls===1 && dropData.get('Registration version')==='SS-CAMP-DROPIN-V1' && dropData.get('Camp booking kind')==='dropin' && dropData.get('Price CAD')==='360' && dropData.get('Covered dates')==='2026-12-28, 2026-12-30, 2027-01-01' && dropData.get('Camp session keys').split('; ').length===6,'Drop-in intake sends only the chosen dates, exact slots and canonical price once');
    check(doc.querySelector('#camp-receipt').textContent.includes('$360 CAD') && !doc.querySelector('#camp-receipt').textContent.includes('Dec 29'),'Drop-in receipt lists selected dates and total');
    doc=await load('boxing-camp-registration.html?week=christmas&kind=week&slot=pm&price=1#camp-booking',320);
    check(doc.querySelector('[data-camp-price]').textContent==='$185 CAD' && doc.querySelector('#camp-dates').textContent.includes('Jan 1, 2027'),'Boxing registration keeps its own $185 package despite untrusted week, kind and price parameters');
    check(doc.querySelector('#camp-booking-title').textContent==='Winter Camp — Week 2' && doc.querySelector('[data-camp-standard]').textContent==='$250' && doc.querySelector('[data-camp-saving]').textContent==='$65','Week 2 registration shows the numbered name and $65 savings');
    doc.querySelector('[name="Daily session"]').value='both';doc.querySelector('[name="Daily session"]').dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    check(doc.querySelector('[data-camp-price]').textContent==='$315 CAD' && doc.querySelector('[data-camp-lunch]').textContent.includes('Supervised lunch included'),'Boxing Week both-session package is $315 with lunch');
    check(doc.querySelector('[data-camp-standard]').textContent==='$370' && doc.querySelector('[data-camp-saving]').textContent==='$55','Week 2 full-day bundle saves $55 against two $185 half-day weeks');
    check(doc.querySelector('[data-camp-info-price]').textContent==='$315 CAD' && doc.querySelector('[data-camp-info-savings]').textContent==='Morning + afternoon separately: $370 · Save $55','Week 2 information card shows the selected package and savings');
    doc.querySelector('[name="Booking option"][value="dropin"]').click();
    for(const date of ['2026-12-28','2027-01-01'])doc.querySelector('[name="Camp days"][value="'+date+'"]').click();
    check(doc.querySelector('[data-camp-total]').textContent==='$240 CAD' && doc.querySelector('#camp-dates').textContent.includes('Jan 1, 2027'),'Week 2 drop-ins include New Year’s Day at the normal $60 per slot');
    doc.querySelector('[name="Booking option"][value="week"]').click();
    check(doc.querySelector('[data-camp-day-picker]').hidden && doc.querySelector('[data-camp-total]').textContent==='$315 CAD','Switching back to a package restores its full week and approved price');
    doc=await load('contact.html?program=camps&utm_source=private%40example.invalid#contact-inquiry');
    check(doc.querySelector('[name="Topic"]').value==='Winter camps' && !doc.querySelector('[name="Message"]').value,'Camp inquiry link selects the right topic without writing a message for the parent');
    const contact=doc.querySelector('form');
    check([...contact.querySelectorAll('[required]')].map(el=>el.name).sort().join(',')==='Message,email','Contact only requires email and a message');
    const more=contact.querySelector('[data-optional-fields]');more.querySelector('summary').click();
    check(more.open && more.querySelector('[name="Referral source"]').getClientRects().length && doc.documentElement.scrollWidth<=doc.documentElement.clientWidth+1,'Tell us more opens optional context without overflow');
    contact.elements.namedItem('email').value='test@example.invalid';contact.elements.namedItem('Message').value='Mocked contact test';contact.elements.namedItem('Referral source').value='community';
    contact.elements.namedItem('Name').value='Example Parent';contact.elements.namedItem('Player or session details').value='Age 8, Thursday';
    let contactData;frame.contentWindow.fetch=async(url,options)=>{contactData=options.body;return {ok:true,json:async()=>({next:'https://formspree.io/thanks'})};};
    contact.requestSubmit();await new Promise(resolve=>setTimeout(resolve,30));
    check(contactData.get('Referral source')==='School / community' && doc.querySelector('[data-feedback]').textContent.includes('message was submitted') && doc.activeElement===doc.querySelector('[data-feedback]'),'Contact inquiry preserves attribution and focuses a truthful submitted message with email next steps');
    check(contactData.get('Name')==='Example Parent' && contactData.get('Topic')==='Winter camps' && contactData.get('Player or session details')==='Age 8, Thursday','Optional name, enquiry topic and player/session context reach the inquiry');
    check(!['Campaign source (URL tag)','Campaign medium (URL tag)','Campaign name (URL tag)'].some(key=>contactData.has(key)),'An invalid personal campaign value clears prior attribution and cannot reach the contact request');
  } catch(error) {
    check(false,error.message);
  } finally {
    document.querySelector('#status').textContent=`Complete: ${passed} passed, ${failed} failed`;
    document.body.dataset.result=failed?'fail':'pass';
  }
})();
