package ai.minepilot.app;
import android.app.Activity;
import android.content.*;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.view.Gravity;
import android.widget.*;
public final class ScreenPerceptionActivity extends Activity implements ScreenCaptureService.Listener {
 private static final int REQUEST_CAPTURE=7401;
 private ImageView preview; private TextView state,metrics; private ScreenCaptureService service;
 private boolean bound,waiting;
 private final ServiceConnection connection=new ServiceConnection(){
  public void onServiceConnected(ComponentName n,IBinder b){service=((ScreenCaptureService.LocalBinder)b).getService();bound=true;service.setListener(ScreenPerceptionActivity.this);}
  public void onServiceDisconnected(ComponentName n){bound=false;service=null;if(state!=null)state.setText("Capture service disconnected");}
 };
 @Override protected void onCreate(Bundle b){
  super.onCreate(b); LinearLayout root=new LinearLayout(this);root.setOrientation(1);root.setPadding(20,20,20,20);root.setBackgroundColor(0xff101923);
  TextView title=new TextView(this);title.setText("Minecraft screen · live perception");title.setTextColor(0xff65e4ad);title.setTextSize(21);title.setGravity(Gravity.CENTER_VERTICAL);root.addView(title);
  state=new TextView(this);state.setTextColor(0xffd5e0eb);state.setTextSize(14);state.setText("Not capturing. Start while Minecraft PE is visible.");state.setPadding(0,12,0,8);root.addView(state);
  preview=new ImageView(this);preview.setBackgroundColor(0xff172839);preview.setScaleType(ImageView.ScaleType.FIT_CENTER);root.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
  metrics=new TextView(this);metrics.setTextColor(0xffb6c5d6);metrics.setTextSize(12);metrics.setPadding(0,10,0,10);metrics.setText("Waiting for first frame");root.addView(metrics);
  TextView privacy=new TextView(this);privacy.setTextColor(0xff9eafc2);privacy.setTextSize(12);
  privacy.setText("Android asks for consent each session. No frame files, cloud upload, NVIDIA calls or continuous recording. Sampling is capped at 2 fps and 960 px on the long edge. Android 14+ may let you select the Minecraft app window; older Android versions capture the full display.");root.addView(privacy);
  Button start=new Button(this);start.setText("Start screen capture");start.setOnClickListener(v->requestCapture());root.addView(start);
  Button stop=new Button(this);stop.setText("Stop capture");stop.setOnClickListener(v->stopCapture());root.addView(stop);
  setContentView(root);bindService(new Intent(this,ScreenCaptureService.class),connection,Context.BIND_AUTO_CREATE);
 }
 private void requestCapture(){
  if(waiting)return;MediaProjectionManager m=(MediaProjectionManager)getSystemService(MEDIA_PROJECTION_SERVICE);
  if(m==null){state.setText("Screen capture is not supported.");return;}waiting=true;
  try{startActivityForResult(m.createScreenCaptureIntent(),REQUEST_CAPTURE);}catch(RuntimeException e){waiting=false;state.setText("Could not open Android screen-sharing consent.");}
 }
 @Override protected void onActivityResult(int request,int result,Intent data){
  super.onActivityResult(request,result,data);if(request!=REQUEST_CAPTURE)return;waiting=false;
  if(result!=RESULT_OK||data==null){state.setText("Capture cancelled. Nothing is being captured.");return;}
  Intent i=new Intent(this,ScreenCaptureService.class).setAction(ScreenCaptureService.ACTION_START)
   .putExtra(ScreenCaptureService.EXTRA_RESULT_CODE,result).putExtra(ScreenCaptureService.EXTRA_RESULT_DATA,data);
  try{if(Build.VERSION.SDK_INT>=26)startForegroundService(i);else startService(i);if(!bound)bindService(new Intent(this,ScreenCaptureService.class),connection,Context.BIND_AUTO_CREATE);state.setText("Starting capture…");}
  catch(RuntimeException e){state.setText("Could not start protected screen capture.");}
 }
 private void stopCapture(){try{startService(new Intent(this,ScreenCaptureService.class).setAction(ScreenCaptureService.ACTION_STOP));}catch(RuntimeException ignored){}preview.setImageDrawable(null);state.setText("Capture stopped.");}
 public void onFrame(android.graphics.Bitmap bitmap,ScreenFrameAnalyzer.Result r){
  runOnUiThread(()->{if(isFinishing()||isDestroyed()){bitmap.recycle();return;}
   android.graphics.Bitmap old=preview.getDrawable() instanceof android.graphics.drawable.BitmapDrawable?((android.graphics.drawable.BitmapDrawable)preview.getDrawable()).getBitmap():null;
   preview.setImageBitmap(bitmap);if(old!=null&&old!=bitmap&&!old.isRecycled())old.recycle();
   metrics.setText("Frame "+r.frameNumber+" · "+r.width+"×"+r.height+" · luminance "+r.meanLuma+"/255 · scene change "+r.sceneChange+" · "+r.framesPerSecond+" fps\nLocal frame telemetry only. Bedrock packet perception remains authoritative for entities, blocks and gameplay.");
  });
 }
 public void onCaptureState(String s){runOnUiThread(()->{if(state!=null)state.setText(s);});}
 @Override protected void onDestroy(){if(bound){service.setListener(null);unbindService(connection);bound=false;}super.onDestroy();}
}
