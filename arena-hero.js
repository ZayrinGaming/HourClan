(() => {
  const poster = document.getElementById('arena-poster');
  const canvas = document.getElementById('arena-motion');
  const toggle = document.getElementById('arena-motion-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const surface = canvas.getContext('2d',{alpha:false});
  if (!surface) return;

  let visible = false;
  let paused = motion.matches;
  let frame = 0;
  let previous = 0;
  let seconds = 0;
  let render;

  function createScene() {
    const width = canvas.width = Math.min(window.innerWidth <= 620 ? 840 : 1280,poster.naturalWidth);
    const height = canvas.height = Math.round(width * poster.naturalHeight / poster.naturalWidth);

    // Feather each piece into the surrounding shot so the camera and arena stay still.
    function layer(left,top,right,bottom,oval = true) {
      const image = document.createElement('canvas');
      const x = Math.round(left * width), y = Math.round(top * height);
      const w = image.width = Math.round((right-left) * width);
      const h = image.height = Math.round((bottom-top) * height);
      const ctx = image.getContext('2d');
      ctx.scale(w,h);
      ctx.drawImage(poster,-x/w,-y/h,width/w,height/h);
      ctx.globalCompositeOperation = 'destination-in';
      if (oval) {
        const feather = ctx.createRadialGradient(.52,.51,.14,.52,.51,.5);
        feather.addColorStop(0,'#fff');
        feather.addColorStop(.65,'#fff');
        feather.addColorStop(1,'transparent');
        ctx.fillStyle = feather;
        ctx.fillRect(0,0,1,1);
      } else {
        for (const vertical of [false,true]) {
          const feather = ctx.createLinearGradient(0,0,vertical ? 0 : 1,vertical ? 1 : 0);
          feather.addColorStop(0,'transparent');
          feather.addColorStop(.12,'#fff');
          feather.addColorStop(.88,'#fff');
          feather.addColorStop(1,'transparent');
          ctx.fillStyle = feather;
          ctx.fillRect(0,0,1,1);
        }
      }
      return {image,x,y,w,h};
    }

    const glass = layer(.574,.087,.798,.708,false);
    const leftCape = layer(.12,.53,.5,.888);
    const rightCape = layer(.838,.543,1,.858);
    const hair = layer(.861,.368,.955,.497);

    function ripple(piece,time,phase,strength,anchoredRight) {
      const {image,x,y,w,h} = piece;
      const strip = 2;
      for (let column=0; column<w; column+=strip) {
        const position = column/w;
        const looseEnd = anchoredRight ? 1-position : position;
        const bend = Math.sin(time*1.9 + position*7 + phase) +
                     .37*Math.sin(time*3.1 - position*12 + phase);
        const shift = bend * looseEnd * strength * height;
        const size = Math.min(strip,w-column);
        surface.drawImage(image,column,0,size,h,x+column,y+shift,size,h);
      }
    }

    const sand = Array.from({length:100},() => ({
      phase:Math.random(),
      spread:(Math.random()-.5)*.004,
      pace:.65+Math.random()*1.6,
      size:.35+Math.random()*.75
    }));
    const dust = Array.from({length:92},() => ({
      x:(Math.random()<.5 ? -1 : 1)*(.089+Math.random()*.078),
      phase:Math.random(),
      pace:.09+Math.random()*.17,
      size:.45+Math.random()*1.5
    }));

    const ribbonDust = Array.from({length:110},() => ({
      phase:Math.random(),
      scatter:(Math.random()-.5)*.043,
      size:.45+Math.random()*1.1
    }));

    function trailPoint(progress,lift) {
      const angle = progress*9.8+.015;
      const radius = (.13-.043*progress)*Math.sin(Math.PI*(.22+.73*progress));
      return {
        x:width*(.685+Math.sin(angle)*radius),
        y:height*(.104+.64*progress-.05*Math.sin(angle)) + lift*(1-progress*.65)
      };
    }

    function drawTrail(time,lift) {
      surface.save();
      surface.globalCompositeOperation = 'screen';
      surface.lineCap = 'round';
      const scale = width/1280;
      for (let i=0; i<80; i++) {
        const progress = i/80;
        const from = trailPoint(progress,lift);
        const to = trailPoint((i+1)/80,lift);
        const edge = Math.sin(Math.PI*progress)**.7;
        const front = .54+.46*Math.sin(progress*10)**2;
        const brightness = (.9+.1*Math.cos(progress*28-time*3))*edge*front;
        surface.beginPath();
        surface.moveTo(from.x,from.y);
        surface.lineTo(to.x,to.y);
        surface.lineWidth = 8*scale;
        surface.strokeStyle = 'rgba(242,154,32,'+brightness*.09+')';
        surface.stroke();
        surface.lineWidth = 3.2*scale;
        surface.strokeStyle = 'rgba(255,192,68,'+brightness*.38+')';
        surface.stroke();
        surface.lineWidth = 1.1*scale;
        surface.strokeStyle = 'rgba(255,232,160,'+brightness*.82+')';
        surface.stroke();
      }
      surface.fillStyle = '#ffc77a';
      for (const particle of ribbonDust) {
        const progress = (particle.phase+time*.105)%1;
        const point = trailPoint(progress,lift);
        surface.globalAlpha = Math.sin(Math.PI*progress)*.56;
        surface.fillRect(point.x+width*particle.scatter*.48,
                         point.y+height*particle.scatter,particle.size,particle.size);
      }
      surface.restore();
    }

    const fog = document.createElement('canvas');
    fog.width = 240;
    fog.height = 110;
    const fogCtx = fog.getContext('2d');
    fogCtx.globalCompositeOperation = 'screen';
    for (const [x,y,r,opacity] of [[65,56,53,.15],[116,52,51,.19],[161,49,43,.15],[197,62,35,.10],[89,38,24,.12],[139,68,31,.13]]) {
      const glow = fogCtx.createRadialGradient(x,y,0,x,y,r);
      glow.addColorStop(0,'rgba(191,179,163,'+opacity+')');
      glow.addColorStop(1,'rgba(191,179,163,0)');
      fogCtx.fillStyle = glow;
      fogCtx.fillRect(x-r,y-r,2*r,2*r);
    }

    return time => {
      surface.drawImage(poster,0,0,width,height);
      ripple(leftCape,time,.45,.031,true);
      ripple(rightCape,time,2.85,.036,false);
      ripple(hair,time,1.4,.014,false);

      const lift = Math.sin(time*.98)*height*.016;
      surface.drawImage(glass.image,glass.x,glass.y+lift);
      drawTrail(time,lift);
      const center = width*.685;
      surface.globalCompositeOperation = 'screen';
      surface.fillStyle = '#ffd785';
      for (const grain of sand) {
        const progress = (grain.phase+time*grain.pace)%1;
        const y = height*(.395 + progress*.129) + lift;
        surface.globalAlpha = .35 + .54*Math.sin(Math.PI*progress);
        surface.fillRect(center+grain.spread*width,y,grain.size,height*.0012+grain.size);
      }
      surface.fillStyle = '#eeb761';
      for (const grain of dust) {
        const progress = (grain.phase+time*grain.pace)%1;
        const x = center+width*(grain.x+.009*Math.sin(progress*6+grain.phase*32+time));
        const y = height*(.13+.67*progress)+lift*.25;
        surface.globalAlpha = Math.sin(Math.PI*progress)*.75;
        surface.fillRect(x,y,grain.size,grain.size*1.7);
      }
      for (let i=0; i<5; i++) {
        const phase = (time*(.023+i*.004)+i*.237)%1;
        const x = width*(phase*1.55-.46);
        const y = height*(.68+i*.047+.022*Math.sin(time*.55+i));
        surface.globalAlpha = Math.sin(phase*Math.PI)*.95;
        surface.drawImage(fog,x,y,width*(.53-i*.035),height*.22);
      }
      surface.globalAlpha = 1;
      surface.globalCompositeOperation = 'source-over';
    };
  }

  function draw(now) {
    if (!previous || now-previous >= 31) {
      if (previous) seconds += Math.min(now-previous,60) / 1000;
      render(seconds);
      previous = now;
    }
    frame = requestAnimationFrame(draw);
  }

  function update() {
    cancelAnimationFrame(frame);
    frame = previous = 0;
    if (!poster.naturalWidth || !visible || document.hidden) {
      canvas.hidden = toggle.hidden = true;
      return;
    }
    toggle.hidden = false;
    toggle.textContent = paused ? 'Play animation' : 'Pause animation';
    render ??= createScene();
    render(seconds);
    canvas.hidden = false;
    if (!paused) frame = requestAnimationFrame(draw);
  }

  toggle.addEventListener('click',() => {
    paused = !paused;
    update();
  });
  poster.addEventListener('load',update);
  motion.addEventListener('change',event => {
    paused = event.matches;
    update();
  });
  document.addEventListener('visibilitychange',update);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  observer.observe(canvas.parentElement);
})();
