"""Builds the part models of the game.

/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python-exit-code 1 \\
  --python scripts/parts/build.py -- booster_engine [far] [texture size] [folder]

With `far` it builds the version for distant views, <name>-far.glb.
"""
import importlib
import os
import sys

import bpy

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
sys.dont_write_bytecode = True
import kit  # noqa: E402

args = sys.argv[sys.argv.index('--') + 1:]
far = 'far' in args
if far:
    args.remove('far')
bpy.ops.wm.read_factory_settings(use_empty=True)
part = importlib.import_module(args[0])
name = args[0].replace('_', '-') + ('-far' if far else '')
part.build()
full = kit.join('full')
kit.light = True
(part.build_far if far else part.build)()
kit.finish(full, kit.join(name, 65 if far else 50), part.LENGTH, part.RADIUS, int(args[1]) if len(args) > 1 else part.TEXTURE // (4 if far else 1),
           args[2] if len(args) > 2 else os.path.join(here, '../../public/models/parts'), far,
           getattr(part, 'REACH', None), getattr(part, 'SHARP', ('normal',)))
