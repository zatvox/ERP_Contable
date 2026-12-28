#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
versionar.py — pone la MISMA versión a todos los .js y .css del ERP.

POR QUÉ EXISTE
--------------
GitHub Pages y el navegador cachean los archivos. Cuando se sube un cambio,
los usuarios pueden seguir corriendo el archivo viejo por horas, y con un
Ctrl+Shift+R no siempre alcanza porque el CDN de Pages también cachea.
La única forma segura es cambiar la URL: `supabase-client.js?v=23`.

POR QUÉ TODOS A LA VEZ, Y NO SOLO ALGUNOS
-----------------------------------------
Si el mismo módulo se carga una vez con `?v=23` y otra sin versión, el
navegador lo trata como DOS módulos distintos y crea dos instancias. Con
supabase-client.js eso significa dos contextos de empresa conviviendo: un
módulo filtra por JHIRO y el otro por BENJI, sin ningún error en consola.
Por eso esto es todo-o-nada: una sola versión para el sistema entero.

USO
---
    python versionar.py            → sube la versión en 1 y la aplica
    python versionar.py 30         → fija la versión 30
    python versionar.py --verificar → no cambia nada; solo revisa que no
                                      quede ninguna referencia sin versionar

Correr SIEMPRE antes de un push que toque .js o .css.
"""
import os, re, sys, json

RAIZ = os.path.dirname(os.path.abspath(__file__))
ESTADO = os.path.join(RAIZ, '.version-assets.json')
SALTAR_DIRS = {'_backup_erp', '_por_borrar', 'node_modules', '.git', 'assets/sql'}

# Referencias locales a versionar. Se deja fuera todo lo que empiece por
# http(s):// — las librerías de CDN traen su propia versión en la URL.
PATRONES = [
    # HTML: <script src="...js">  y  <link href="...css">
    (re.compile(r'(?P<a>\b(?:src|href)=")(?P<url>(?!https?://|//|data:)[^"]+?\.(?:js|css))(?:\?v=\d+)?(?P<b>")'), '{a}{url}?v={v}{b}'),
    # JS: import … from '…js'   y   export … from '…js'
    (re.compile(r"(?P<a>\bfrom\s+')(?P<url>(?!https?://)[^']+?\.js)(?:\?v=\d+)?(?P<b>')"), "{a}{url}?v={v}{b}"),
    # JS: import './x.js'  — import de solo efecto, sin `from`. Es el que más
    # fácil se escapa: no tiene `from` y no se ve en una búsqueda normal.
    (re.compile(r"(?P<a>^\s*import\s+')(?P<url>(?!https?://)[^']+?\.js)(?:\?v=\d+)?(?P<b>')", re.M), "{a}{url}?v={v}{b}"),
    # JS: import('…js')
    (re.compile(r"(?P<a>\bimport\(\s*')(?P<url>(?!https?://)[^']+?\.js)(?:\?v=\d+)?(?P<b>'\s*\))"), "{a}{url}?v={v}{b}"),
    # JS: import dinámico armado por concatenación (ayuda.js)
    (re.compile(r"(?P<a>')(?P<url>\.js)\?v=\d+(?P<b>')"), "{a}{url}?v={v}{b}"),
    # JS: new URL('../../css/x.css', import.meta.url) — hojas de estilo que
    # algunos módulos inyectan solos. No crean doble instancia como los .js,
    # pero se cachean igual, así que entran al mismo versionado.
    (re.compile(r"(?P<a>new URL\(\s*')(?P<url>(?!https?://)[^']+?\.(?:css|js))(?:\?v=[\w\-]+)?(?P<b>')"), "{a}{url}?v={v}{b}"),
]

def archivos():
    for base, dirs, files in os.walk(RAIZ):
        rel = os.path.relpath(base, RAIZ).replace('\\', '/')
        dirs[:] = [d for d in dirs if d not in SALTAR_DIRS and not d.startswith('.')]
        if any(rel == s or rel.startswith(s + '/') for s in SALTAR_DIRS):
            continue
        for f in files:
            if f.endswith(('.html', '.js')) and f != os.path.basename(__file__):
                yield os.path.join(base, f)

def aplicar(v):
    tocados, cambios = 0, 0
    for ruta in archivos():
        with open(ruta, encoding='utf-8') as fh:
            orig = fh.read()
        txt = orig
        for rx, plantilla in PATRONES:
            def rep(m):
                d = m.groupdict()
                return plantilla.format(v=v, **d)
            txt, n = rx.subn(rep, txt)
            cambios += n
        if txt != orig:
            with open(ruta, 'w', encoding='utf-8') as fh:
                fh.write(txt)
            tocados += 1
    return tocados, cambios

SIN_VERSION = [
    re.compile(r'\b(?:src|href)="(?!https?://|//|data:)[^"]+?\.(?:js|css)"'),
    re.compile(r"\bfrom\s+'(?!https?://)[^']+?\.js'"),
    re.compile(r"\bimport\(\s*'(?!https?://)[^']+?\.js'\s*\)"),
    re.compile(r"new URL\(\s*'(?!https?://)[^']+?\.(?:css|js)'"),
    re.compile(r"^\s*import\s+'(?!https?://)[^']+?\.js'", re.M),
]

def verificar():
    faltan = []
    for ruta in archivos():
        with open(ruta, encoding='utf-8') as fh:
            txt = fh.read()
        for rx in SIN_VERSION:
            for m in rx.finditer(txt):
                faltan.append((os.path.relpath(ruta, RAIZ), m.group(0)[:90]))
    return faltan

def versiones_mezcladas(esperada=None):
    """Referencias versionadas con un ?v= distinto al esperado.

    El verificador original solo buscaba referencias SIN versión. Pero una
    referencia con la versión VIEJA pasa ese chequeo y produce exactamente el
    problema que el versionado quiere evitar: el mismo módulo cargado dos
    veces, con dos estados separados y sin un solo error en consola.
    Pasó el 2026-12-24 — imports nuevos escritos a mano con ?v=27 mientras el
    resto del sistema iba en 28.
    """
    esperada = esperada if esperada is not None else leer_version()
    rx = re.compile(r"(?<!https:)(?<!http:)[\w./-]+\.(?:js|css)\?v=(\d+)")
    malas = []
    for ruta in archivos():
        with open(ruta, encoding='utf-8') as fh:
            txt = fh.read()
        for m in rx.finditer(txt):
            if int(m.group(1)) != esperada:
                malas.append((os.path.relpath(ruta, RAIZ), m.group(0)[:90], m.group(1)))
    return malas

def leer_version():
    try:
        with open(ESTADO, encoding='utf-8') as fh:
            return int(json.load(fh).get('version', 0))
    except Exception:
        return 0

if __name__ == '__main__':
    args = [a for a in sys.argv[1:]]
    if '--verificar' in args:
        faltan = verificar()
        if faltan:
            print(f'FALTAN {len(faltan)} referencia(s) sin versionar:')
            for r, t in faltan[:40]:
                print(f'   {r}: {t}')
            sys.exit(1)
        mezcladas = versiones_mezcladas()
        if mezcladas:
            vs = sorted({x[2] for x in mezcladas})
            print(f'MEZCLADAS: {len(mezcladas)} referencia(s) en versión {", ".join(vs)} cuando la actual es {leer_version()}.')
            print('El mismo módulo cargado con dos ?v= distintos se instancia DOS veces.')
            for r, t, _ in mezcladas[:40]:
                print(f'   {r}: {t}')
            print('Arreglo: correr «python versionar.py» para unificar todo.')
            sys.exit(1)
        print(f'OK · versión {leer_version()} · todas las referencias versionadas y en la misma versión')
        sys.exit(0)

    v = int(args[0]) if args and args[0].isdigit() else leer_version() + 1
    tocados, cambios = aplicar(v)
    with open(ESTADO, 'w', encoding='utf-8') as fh:
        json.dump({'version': v}, fh)
    print(f'Versión {v} aplicada · {cambios} referencia(s) en {tocados} archivo(s)')
    faltan = verificar()
    if faltan:
        print(f'OJO: quedaron {len(faltan)} sin versionar — revisalas antes de pushear:')
        for r, t in faltan[:20]:
            print(f'   {r}: {t}')
        sys.exit(1)
    mezcladas = versiones_mezcladas(v)
    if mezcladas:
        print(f'OJO: {len(mezcladas)} referencia(s) quedaron en otra versión:')
        for r, t, _ in mezcladas[:20]:
            print(f'   {r}: {t}')
        sys.exit(1)
    print(f'Verificado: todas las referencias locales en v={v}, sin versiones mezcladas.')
