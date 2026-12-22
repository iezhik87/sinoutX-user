import {
  Color,DirectionalLight,HemisphereLight,InstancedMesh,MeshStandardMaterial,Object3D,
  Scene,SphereGeometry,WebGLRenderer,type Vector3,type PerspectiveCamera,
} from 'three'

type Point={p:Vector3;color:string;r:number;id:string}

// Composite the WebGL surface into the label canvas. This keeps hit testing,
// keyboard focus and the software fallback on the same display coordinates.
export function createSpaceGpu(nodes:Point[]){
  const surface=document.createElement('canvas')
  const gl=surface.getContext('webgl2',{alpha:true,antialias:true})
  if(!gl)return null
  const renderer=new WebGLRenderer({canvas:surface,context:gl,alpha:true,antialias:true})
  renderer.setClearColor(0,0)
  const scene=new Scene()
  const geometry=new SphereGeometry(1,22,16)
  const material=new MeshStandardMaterial({roughness:.23,metalness:.22})
  const spheres=new InstancedMesh(geometry,material,nodes.length)
  spheres.frustumCulled=false
  const key=new DirectionalLight(0xfff4ef,2.8)
  const rim=new DirectionalLight(0xb7a0ff,3.3)
  const target=new Object3D()
  key.target=target;rim.target=target
  scene.add(target,spheres,new HemisphereLight(0xfffaff,0x7658ba,1.48),key,rim)
  const marker=new Object3D(),color=new Color()
  return {
    render(ctx:CanvasRenderingContext2D,camera:PerspectiveCamera,w:number,h:number,selected:string){
      if(gl.isContextLost())return false
      if(surface.width!==ctx.canvas.width||surface.height!==ctx.canvas.height)
        renderer.setSize(ctx.canvas.width,ctx.canvas.height,false)
      key.position.set(-3,4,4).applyQuaternion(camera.quaternion)
      rim.position.set(3,1,-3).applyQuaternion(camera.quaternion)
      const scale=2*Math.tan(camera.fov*Math.PI/360)/h
      for(let i=0;i<nodes.length;i++){
        const n=nodes[i]
        marker.position.copy(n.p)
        const depth=-marker.position.applyMatrix4(camera.matrixWorldInverse).z
        marker.position.copy(n.p)
        marker.scale.setScalar(Math.max(0,n.r*scale*depth))
        marker.updateMatrix()
        spheres.setMatrixAt(i,marker.matrix)
        spheres.setColorAt(i,color.set(n.id===selected?'#ff8864':n.color))
      }
      spheres.instanceMatrix.needsUpdate=true
      if(spheres.instanceColor)spheres.instanceColor.needsUpdate=true
      renderer.render(scene,camera)
      ctx.drawImage(surface,0,0,w,h)
      return true
    },
    dispose(){
      geometry.dispose();material.dispose();spheres.dispose()
      renderer.dispose();renderer.forceContextLoss()
    },
  }
}
