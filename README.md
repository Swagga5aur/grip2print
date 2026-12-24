# grip2print

Turns a COLLADA (`.dae`) or Wavefront (`.obj`) model and its texture pictures
into a sealed, coloured 3MF for 3D printing. It is a plain web page: everything runs in the browser,
and no file is uploaded anywhere.

## Use it

1. Drop in the folder with the model and its pictures (PNG, JPG, WebP, BMP or
   GIF), or use **Open a folder** / **Open files**. An `.obj` needs its `.mtl`
   too: it says which picture goes where. Pictures are matched by file name.
   If the same pictures are there in several folders, such as a sharper or a
   differently coloured version, choose one under **Textures**.
2. Check the parts and the height. Untick what should not be printed, such as
   a glass lens over an eye. Parts that look see-through start unticked.
3. **Make it printable.** Overlapping and open pieces become one solid.
4. Choose how many colours to keep, and click a colour to match your filament.
5. **Save 3MF** for a slicer that reads standard 3MF colours, or **Save STL**
   for the shape alone.
6. The trash can clears the page for the next model. Your own files are not
   touched.

| Setting | What it does |
| --- | --- |
| Detail | The grid the solid is built on. Smaller follows the model closer, and takes longer and more memory. |
| Thinnest sheet | How thick to make surfaces that have no thickness of their own. |
| Colours | How many colours the textures are gathered into. |
| Smallest patch | Colour patches smaller than this take the colour round them. |

## Put it on GitHub Pages

There is nothing to build.

1. Make a new repository on GitHub and upload everything in this folder, so
   that `index.html` is at the top. Do not upload models or textures you have
   no right to share.
2. In the repository: **Settings → Pages → Deploy from a branch**, choose
   `main` and `/ (root)`, and save.
3. After a minute or so the page is at
   `https://<your name>.github.io/<repository>/`.

To run it on your own computer, serve the folder and open the address shown,
for example with `npx http-server`. Opening `index.html` by double-clicking
does not work: browsers block page modules from plain files.

## How it works

| File | What it does |
| --- | --- |
| `js/dae.js` | Reads the `.dae`: meshes, scene, skeleton pose, materials |
| `js/obj.js` | Reads the `.obj` and `.mtl`: faces, materials, point colours |
| `js/sets.js` | Finds the folders of pictures that fit the model |
| `js/solid.js` | Closes the pieces and builds one sealed surface round them |
| `js/colour.js` | Reads the textures onto the new surface and picks the colours |
| `js/files.js` | Writes the 3MF and the STL |
| `js/worker.js` | Runs the above off the page's own thread |
| `js/app.js`, `js/view.js` | The page and its 3D view |

Tests of everything but the page itself, with Node 22 or newer: `npm test`.

## Limits

- Only the colour textures are used. Normal maps, which fake relief with
  light, are not turned into real relief.
- TGA and DDS textures have to be converted to PNG first.
- Animations are ignored: the model is printed in the pose the file holds.
- How the 3MF's colours are taken is up to the slicer. PrusaSlicer passes over
  colours stored this way.

## Credits and licence

Made by Lasse Brams Vinther ([Swagga5aur](https://github.com/Swagga5aur)), with
code written by [Claude](https://claude.ai), Anthropic's AI model.

grip2print is under the [MIT licence](LICENSE). `vendor/three` holds
[three.js](https://threejs.org), under its own MIT licence.
