/* Genko — páginas de paquete.
   Se carga DESPUÉS de genko.js y solo añade lo propio de estas páginas:
   1) el barrido de "carga" de cada módulo al entrar en pantalla
   2) el mensaje de WhatsApp adaptado al paquete que se está viendo */
(function () {
  var NUM = '51970741197';

  document.addEventListener('DOMContentLoaded', function () {

    /* 1 · barrido de energía, uno por uno */
    var tarjetas = document.querySelectorAll('.ene');
    if (!('IntersectionObserver' in window)) {
      for (var k = 0; k < tarjetas.length; k++) tarjetas[k].classList.add('on');
    } else {
      var obs = new IntersectionObserver(function (ent, o) {
        for (var i = 0; i < ent.length; i++) {
          if (!ent[i].isIntersecting) continue;
          var el = ent[i].target;
          var fila = +(el.dataset.orden || 0) % 3;      // escalona por columna
          setTimeout(function (n) { n.classList.add('on'); }, fila * 110, el);
          o.unobserve(el);
        }
      }, { threshold: 0.2, rootMargin: '0px 0px -8% 0px' });
      for (var j = 0; j < tarjetas.length; j++) {
        tarjetas[j].dataset.orden = j;
        obs.observe(tarjetas[j]);
      }
    }

    /* 2 · WhatsApp con el paquete en el mensaje */
    var paq = document.body.getAttribute('data-paquete');
    if (!paq) return;
    var texto = 'Hola, me interesa el plan ' + paq + ' de Genko. Quisiera una demo.';
    var url = 'https://wa.me/' + NUM + '?text=' + encodeURIComponent(texto);
    var links = document.querySelectorAll('[data-wsp]');
    for (var m = 0; m < links.length; m++) links[m].setAttribute('href', url);
  });
})();
