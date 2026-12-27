(() => {
  const poster = document.getElementById('arena-poster');
  const canvas = document.getElementById('arena-motion');
  const toggle = document.getElementById('arena-motion-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let player;
  let paused = false;

  function createPlayer() {
    const gl = canvas.getContext('webgl',{alpha:false,antialias:false,depth:false});
    if (!gl) return null;
    const program = gl.createProgram();
    const vertex = `
      attribute vec2 position;
      varying vec2 uv;
      void main() {
        uv = vec2(position.x * .5 + .5, .5 - position.y * .5);
        gl_Position = vec4(position,0.,1.);
      }`;
    const fragment = `
      precision mediump float;
      varying vec2 uv;
      uniform sampler2D artwork;
      uniform float time;

      float band(float x, float lo, float hi, float edge) {
        return smoothstep(lo-edge,lo,x) * (1.-smoothstep(hi,hi+edge,x));
      }

      float region(vec2 p, vec2 center, vec2 size) {
        return 1. - smoothstep(.17,1.,length((p-center)/size));
      }

      float random(vec2 p) {
        p = fract(p * vec2(.1031,.11369));
        p += dot(p,p.yx+19.19);
        return fract(p.x*p.y);
      }

      float noise(vec2 p) {
        vec2 cell = floor(p), f = fract(p);
        f = f*f*(3.-2.*f);
        return mix(mix(random(cell),random(cell+vec2(1.,0.)),f.x),
                   mix(random(cell+vec2(0.,1.)),random(cell+vec2(1.,1.)),f.x),f.y);
      }

      vec2 fabric(vec2 p, vec2 center, vec2 size, float phase, float gain) {
        float weight = region(p,center,size) * gain;
        float wave = sin(time*1.8 + p.x*39. + p.y*11. + phase);
        float fold = sin(time*2.85 + p.x*68. - p.y*21. + phase);
        return vec2(.004*fold,.011*wave+.003*fold) * weight;
      }

      float particles(vec2 p, vec2 grid, float speed) {
        p *= grid;
        float column = floor(p.x);
        p.y -= time*speed*(.65+.5*random(vec2(column,3.)));
        vec2 cell = floor(p), f = fract(p);
        if (random(cell+11.) < .53) return 0.;
        vec2 center = vec2(.25+.5*random(cell+4.),.42+.16*random(cell+7.));
        vec2 d = (f-center)*vec2(1.,.60);
        return (1.-smoothstep(.02,.14,length(d))) * (.4+.6*random(cell));
      }

      void main() {
        const float glassX = .685;
        const float glassTop = .136;
        const float glassBottom = .653;
        const float neck = .39;
        const float sandEnd = .524;
        float hover = .014*sin(time*1.02);
        vec2 glass = uv - vec2(0.,hover);
        float glassMask = band(uv.x,glassX-.08,glassX+.08,.027) *
                          band(uv.y,glassTop-.025,glassBottom+.024,.044);
        vec2 source = uv - vec2(0.,hover*glassMask);
        source += fabric(uv,vec2(.345,.716),vec2(.17,.165),.4,1.1);
        source += fabric(uv,vec2(.965,.71),vec2(.10,.16),3.2,1.15);
        source += fabric(uv,vec2(.902,.427),vec2(.045,.052),1.8,.66);
        vec3 color = texture2D(artwork,source).rgb;

        // Sand travels downward in glass coordinates throughout the hover.
        float streamWidth = .0019 + .0012*(glass.y-neck);
        float stream = (1.-smoothstep(.0003,streamWidth,abs(glass.x-glassX))) *
                       band(glass.y,neck,sandEnd,.007);
        float grain = noise(vec2(glass.x*2250.,glass.y*520.-time*165.));
        color += vec3(1.,.64,.19)*stream*(.11+.46*grain);
        float aroundGlass = band(glass.x,glassX-.14,glassX+.14,.028) *
                            band(glass.y,glassTop-.035,glassBottom+.15,.09);
        float outside = 1.-band(glass.x,glassX-.064,glassX+.064,.026) *
                            band(glass.y,glassTop,glassBottom,.03);
        float dust = particles(glass,vec2(160.,35.),3.9) +
                     .38*particles(glass+vec2(.071,.118),vec2(210.,46.),2.4);
        color += vec3(1.,.71,.26)*dust*aroundGlass*outside*.52;

        vec2 haze = uv*vec2(7.,16.) - vec2(time*.23,.20*sin(time*.38));
        float wisps = noise(haze)*.65 + noise(haze*2.05+vec2(time*.08,3.))*.35;
        float ground = smoothstep(.68,.89,uv.y) * (1.-.55*smoothstep(.96,1.,uv.y));
        float mist = smoothstep(.38,.82,wisps)*ground*.28;
        color = mix(color,vec3(.59,.57,.52),mist);
        gl_FragColor = vec4(color,1.);
      }`;

    for (const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader,code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) return null;
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    canvas.width = Math.min(window.innerWidth <= 620 ? 800 : 1280,poster.naturalWidth);
    canvas.height = Math.round(canvas.width * poster.naturalHeight / poster.naturalWidth);
    gl.viewport(0,0,canvas.width,canvas.height);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,quad);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program,'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);

    const artwork = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,artwork);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,poster);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    const time = gl.getUniformLocation(program,'time');
    return seconds => {
      gl.uniform1f(time,seconds);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    };
  }

  let visible = false;
  let frame = 0;
  let previous = 0;
  let seconds = 0;
  function draw(now) {
    if (!previous || now - previous >= 31) {
      if (previous) seconds += Math.min(now - previous,60) / 1000;
      player(seconds);
      previous = now;
    }
    frame = requestAnimationFrame(draw);
  }

  function update() {
    cancelAnimationFrame(frame);
    frame = previous = 0;
    if (motion.matches || !poster.naturalWidth || !visible || document.hidden) {
      canvas.hidden = true;
      toggle.hidden = true;
      return;
    }
    player ??= createPlayer();
    if (!player) return;
    toggle.hidden = false;
    canvas.hidden = false;
    toggle.textContent = paused ? 'Resume animation' : 'Pause animation';
    player(seconds);
    if (!paused) frame = requestAnimationFrame(draw);
  }

  canvas.addEventListener('webglcontextlost',event => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    player = null;
    canvas.hidden = toggle.hidden = true;
  });
  canvas.addEventListener('webglcontextrestored',update);
  toggle.addEventListener('click',() => {
    paused = !paused;
    update();
  });
  poster.addEventListener('load',update);
  motion.addEventListener('change',update);
  document.addEventListener('visibilitychange',update);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  observer.observe(canvas.parentElement);
})();
