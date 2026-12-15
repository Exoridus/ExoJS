import fragment from './distortion3D.frag';
import vertex from './distortion3D.vert';
import gpu from './distortion3D.wgsl';

/** Native shader sources shared with backend qualification. @internal */
export const distortionShaderSources3D = { vertex, fragment, gpu };
