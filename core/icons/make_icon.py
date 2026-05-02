# QueryDB icon: shaded 3-disk database cylinder + gradient lightning bolt on a white tile.
# Rendered onto the macOS 824/1024 grid (transparent margin). Usage: python3 make_icon.py out.png
import zlib, struct, sys, math
N=1024; SS=3; M=100; K=N/(N-2*M)
lerp=lambda a,b,t: tuple(a[i]+(b[i]-a[i])*max(0,min(1,t)) for i in range(3))
BG_TOP=(255,255,255); BG_BOT=(236,241,249)
SIDE_DARK=(23,52,150); SIDE_LIGHT=(86,145,250)
TOP_IN=(186,214,255); TOP_OUT=(96,156,250)
BOLT_TOP=(255,222,89); BOLT_BOT=(255,140,0)
cx, rx, ry, gap = 512, 262, 74, 26
disks=[(230,390),(400,560),(570,730)]              # (top y, bottom y), front disk first
bolt=[(615,355),(410,655),(530,655),(462,915),(712,575),(588,575),(668,355)]
gx=sum(p[0] for p in bolt)/len(bolt); gy=sum(p[1] for p in bolt)/len(bolt)
halo=[(gx+(x-gx)*1.17, gy+(y-gy)*1.17) for x,y in bolt]
def inpoly(x,y,P):
    c=False; j=len(P)-1
    for i in range(len(P)):
        xi,yi=P[i]; xj,yj=P[j]
        if (yi>y)!=(yj>y) and x<(xj-xi)*(y-yi)/(yj-yi)+xi: c=not c
        j=i
    return c
ell=lambda x,y,yc,a=rx,b=ry: ((x-cx)/a)**2+((y-yc)/b)**2
def side(x):  # cylindrical lighting: brightest a little left of centre
    t=(x-cx)/rx
    return lerp(SIDE_DARK,SIDE_LIGHT,1-0.75*(t+0.25)**2)
def color(x,y):
    x=(x-M)*K; y=(y-M)*K
    if not (0<=x<N and 0<=y<N): return None
    r=210; qx=min(max(x,r),N-r); qy=min(max(y,r),N-r)
    if (x-qx)**2+(y-qy)**2>r*r: return None
    bg=lerp(BG_TOP,BG_BOT,y/N)
    if inpoly(x,y,bolt): return lerp(BOLT_TOP,BOLT_BOT,(y-355)/560)
    if inpoly(x,y,halo): return bg
    inx=abs(x-cx)<=rx
    for i,(yt,yb) in enumerate(disks):           # front to back: first hit wins
        if inx and i==0 and ell(x,y,yt)<=1:
            d=math.sqrt(ell(x+70,y+25,yt))       # highlight offset up-left
            return lerp(TOP_IN,TOP_OUT,d)
        if inx and (yt<=y<=yb or ell(x,y,yb)<=1) and (i==0 or ell(x,y,yt)>1 or y>yt):
            return side(x)
        if inx and ell(x,y,yb+gap)<=1 or (inx and yb<y<=yb+gap):  # gap under this disk
            if i<len(disks)-1: return bg
    d=ell(x,y,790,300,46)                         # soft floor shadow
    if d<1: return lerp(bg,(150,160,180),0.45*(1-d)**1.5)
    return bg
rows=[]
for y in range(N):
    line=bytearray(b'\0')
    for x in range(N):
        acc=[0.,0.,0.]; a=0
        for sy in range(SS):
            for sx in range(SS):
                c=color(x+(sx+.5)/SS, y+(sy+.5)/SS)
                if c: acc[0]+=c[0];acc[1]+=c[1];acc[2]+=c[2];a+=1
        k=a or 1
        line+=bytes((int(acc[0]/k),int(acc[1]/k),int(acc[2]/k),255*a//(SS*SS)))
    rows.append(bytes(line))
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
open(sys.argv[1],'wb').write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',N,N,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(b''.join(rows),9))+chunk(b'IEND',b''))
