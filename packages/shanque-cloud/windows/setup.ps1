param([switch]$LayoutCheck)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$cfg=$env:AIGE_SETUP_OPTIONS | ConvertFrom-Json
$env:AIGE_SETUP_OPTIONS=$null
if($cfg.ref -cnotmatch '^[a-z0-9]{20}$'){throw 'Invalid project'}
$project='https://supabase.com/dashboard/project/'+$cfg.ref
$win=[Windows.Markup.XamlReader]::Parse(@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="山雀云  ·  Supabase 连接助手" Width="664" Height="730" MinWidth="560" MinHeight="510" WindowStartupLocation="CenterScreen" Background="#F3F6F8" FontFamily="Microsoft YaHei UI" FontSize="14" Foreground="#193748">
<Window.Resources>
  <Style TargetType="Button">
    <Setter Property="Padding" Value="14,8"/><Setter Property="Margin" Value="0,5,9,5"/>
    <Setter Property="Background" Value="#E3F1EF"/><Setter Property="Foreground" Value="#125B57"/>
    <Setter Property="BorderThickness" Value="0"/><Setter Property="Cursor" Value="Hand"/>
  </Style>
  <Style TargetType="TextBlock"><Setter Property="TextWrapping" Value="Wrap"/><Setter Property="Margin" Value="0,4"/><Setter Property="LineHeight" Value="22"/></Style>
  <Style TargetType="TabItem"><Setter Property="Padding" Value="15,9"/></Style>
  <Style TargetType="TextBox"><Setter Property="Padding" Value="8"/><Setter Property="Margin" Value="0,4"/></Style>
</Window.Resources>
<DockPanel>
 <Border DockPanel.Dock="Top" Background="#143949" Padding="26,18">
   <StackPanel><TextBlock Foreground="#8FDFCF" FontSize="12" Text="SHANQUE CLOUD    /    山雀云"/>
   <TextBlock Foreground="White" FontSize="21" LineHeight="32" FontWeight="Bold" Text="连接 Supabase"/>
   <TextBlock Name="Project" Foreground="#DFEEF3" FontSize="13"/></StackPanel>
 </Border>
 <Border DockPanel.Dock="Bottom" Padding="24,12" Background="#E3ECEF">
   <TextBlock Name="Status" Text="选择一种连接方式。未执行检查，也没有修改线上设置。"/>
 </Border>
 <ScrollViewer VerticalScrollBarVisibility="Auto">
  <StackPanel Margin="22,16">
   <TextBlock Name="Scope" FontSize="13" Foreground="#446474"/>
   <TabControl Name="Modes" Margin="0,8,0,14" BorderBrush="#CFDCE4">
    <TabItem Header="环境变量  ·  日常管理">
     <StackPanel Margin="18,12">
      <TextBlock FontWeight="Bold" Text="管理线上项目，无需每次打开授权页"/>
      <TextBlock Text="在 Supabase 生成个人访问令牌，到 Windows 的「用户变量」中新建下方变量。只在系统窗口填写值，保存后回这里检查。"/>
      <TextBox IsReadOnly="True" Text="SUPABASE_ACCESS_TOKEN" FontFamily="Consolas" FontSize="15"/>
      <WrapPanel><Button Name="Tokens" Content="1　打开个人令牌页 ↗"/><Button Name="Env" Content="2　打开 Windows 环境变量"/></WrapPanel>
      <TextBlock Foreground="#5B6D78" FontSize="13" Text="个人令牌可访问该账号有权限的项目；本工具限定到上方项目。不要使用 anon、publishable 或 service_role 密钥。"/>
      <WrapPanel><Button Name="Check" Background="#116A64" Foreground="White" Content="3　只读检查"/><Button Name="Deploy" Content="核对并部署"/></WrapPanel>
     </StackPanel>
    </TabItem>
    <TabItem Header="浏览器 OAuth">
     <StackPanel Margin="18,12">
      <TextBlock FontWeight="Bold" Text="适合偶尔管理，或由 Agent 平台维护授权"/>
      <TextBlock Text="在当前 Agent 平台添加远程 HTTP 连接器，复制下方项目专属地址并完成官方授权。也可以直接从这里临时授权，入口十分钟有效。"/>
      <TextBox Name="Mcp" IsReadOnly="True" TextWrapping="Wrap" FontFamily="Consolas"/>
      <WrapPanel><Button Name="Copy" Content="复制 MCP 地址"/><Button Name="OAuth" Content="授权并只读检查"/><Button Name="Publish" Content="授权并部署"/></WrapPanel>
     </StackPanel>
    </TabItem>
    <TabItem Header="自托管数据库">
     <StackPanel Margin="18,12">
      <TextBlock FontWeight="Bold" Text="仅适用于自托管 Node 服务 · AIGE_DATABASE_URL"/>
      <TextBlock Text="使用独立的山雀账号体系。此项不能管理线上函数，也不会把现有 Supabase Auth 账号转为本机账号。"/>
      <Button Name="Connect" HorizontalAlignment="Left" Content="查看 Connect → Session pooler ↗"/>
      <TextBlock Text="主机名（仅 Host，端口固定 5432；默认直连）"/>
      <TextBox Name="HostName" MaxLength="150"/>
      <TextBlock Text="数据库密码（原文，无需转义）"/>
      <PasswordBox Name="DbPassword" Padding="8" MaxLength="512"/>
      <WrapPanel><Button Name="TestDb" Content="测试连接"/><Button Name="SaveDb" Content="测试并保存到 Windows 用户变量"/></WrapPanel>
      <TextBlock Foreground="#5B6D78" FontSize="13" Text="保存会替换该用户的同名变量。用户变量不是加密保险库，重启自托管服务后生效。"/>
     </StackPanel>
    </TabItem>
   </TabControl>
   <Border Background="White" Padding="17,10" CornerRadius="5">
    <StackPanel>
     <TextBlock Text="玩家注册  /  默认确认链接" FontWeight="Bold"/>
     <TextBlock Name="MailTip" FontSize="13" Text="默认发信服务限制模板时，可继续使用链接。将游戏确认页加入 Redirect URLs，检查 Site URL，再从游戏重发邮件。自定义 SMTP 或支持模板的套餐可切换数字验证码。"/>
     <TextBox Name="ReturnUrl" IsReadOnly="True" TextWrapping="Wrap" FontSize="13"/>
     <WrapPanel><Button Name="CopyReturn" Content="复制确认页"/><Button Name="Urls" Content="打开 URL 配置 ↗"/><Button Name="Template" Content="邮件模板 ↗"/></WrapPanel>
    </StackPanel>
   </Border>
  </StackPanel>
 </ScrollViewer>
</DockPanel>
</Window>
'@)
function Ui($name){$win.FindName($name)}
function Say($text){(Ui Status).Text=$text}
(Ui Project).Text=$cfg.ref+'    /    '+$cfg.origin
(Ui Scope).Text='本次范围：'+(($cfg.dirs | ForEach-Object {Split-Path -Leaf $_}) -join '、')+$(if($cfg.readOnly){'  ·  仅检查'}else{''})
(Ui Mcp).Text=$cfg.mcp
(Ui HostName).Text='db.'+$cfg.ref+'.supabase.co'
if($cfg.returnUrl){(Ui ReturnUrl).Text=$cfg.returnUrl}
else{(Ui ReturnUrl).Visibility='Collapsed';(Ui CopyReturn).Visibility='Collapsed'}
if($cfg.readOnly){foreach($n in 'Deploy','Publish','SaveDb'){(Ui $n).Visibility='Collapsed'}}
(Ui Copy).Add_Click({[Windows.Clipboard]::SetText($cfg.mcp);Say '已复制项目专属 MCP 地址。'})
(Ui CopyReturn).Add_Click({[Windows.Clipboard]::SetText($cfg.returnUrl);Say '已复制。请在 Redirect URLs 添加这个完整地址，保留末尾斜杠。'})
(Ui Urls).Add_Click({Start-Process ($project+'/auth/url-configuration')})
(Ui Template).Add_Click({Start-Process ($project+'/auth/templates/confirm-sign-up')})
(Ui Tokens).Add_Click({Start-Process 'https://supabase.com/dashboard/account/tokens'})
(Ui Connect).Add_Click({Start-Process ($project+'?showConnect=true')})
(Ui Env).Add_Click({
  Start-Process "$env:SystemRoot\System32\rundll32.exe" -ArgumentList 'sysdm.cpl,EditEnvironmentVariables'
  Say '在上方「用户变量」里新建 SUPABASE_ACCESS_TOKEN，确定保存后回到这里点只读检查。'
})
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromMilliseconds(400)
function Run-Cloud([string]$mode){
  $db=$mode -in 'TestDb','SaveDb'
  $write=$mode -in 'Deploy','Publish'
  if($cfg.readOnly -and ($write -or $mode -eq 'SaveDb')){return}
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.UseShellExecute=$false
  $info.CreateNoWindow=$true
  $info.FileName=$cfg.node
  $info.StandardErrorEncoding=[Text.Encoding]::UTF8
  $info.RedirectStandardError=$true
  $info.RedirectStandardOutput=$true
  [void]$info.EnvironmentVariables.Remove('SUPABASE_ACCESS_TOKEN')
  [void]$info.EnvironmentVariables.Remove('AIGE_DATABASE_URL')
  $options=@($cfg.cli,'cloud')
  if($db){
    $hostname=(Ui HostName).Text.Trim().ToLowerInvariant()
    if($hostname -eq ('db.'+$cfg.ref+'.supabase.co')){$user='postgres'}
    elseif($hostname -cmatch '^[a-z0-9-]+\.pooler\.supabase\.com$'){$user='postgres.'+$cfg.ref}
    else{Say '请只填当前项目直连或 Session pooler 的主机名，不含协议、用户名或端口。';return}
    if(!(Ui DbPassword).Password.Length){Say '请在遮罩框内填写数据库密码。';return}
    $pw=[Uri]::EscapeDataString((Ui DbPassword).Password)
    (Ui DbPassword).Clear()
    $info.EnvironmentVariables['AIGE_DATABASE_URL']='postgresql://'+$user+':'+$pw+'@'+$hostname+':5432/postgres?sslmode=verify-full'
    $options+=@('db-check','--ref',$cfg.ref)
  }else{
    $options+=@('authorize')+@($cfg.dirs)+@('--ref',$cfg.ref,'--origin',$cfg.origin)
    if(!$write){$options+='--read-only'}
    if($mode -in 'Check','Deploy'){
      $pat=[Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN','User')
      if(!$pat){$pat=$env:SUPABASE_ACCESS_TOKEN}
      if(!$pat){Say '尚未设置 SUPABASE_ACCESS_TOKEN。请先完成上面的两步，或切换到浏览器 OAuth。';return}
      $info.EnvironmentVariables['SUPABASE_ACCESS_TOKEN']=$pat
      $options+='--env'
    }
  }
  if($write -and [Windows.MessageBox]::Show($win,"将为上方游戏登记来源、应用缺失迁移，并部署缺失的山雀云函数。已有不同版本的函数不会被覆盖。",'部署到 '+$cfg.ref,'OKCancel','Information') -ne 'OK'){return}
  $info.Arguments=($options | ForEach-Object {
    if($_ -match '["\r\n]'){throw 'Invalid path'}
    '"'+($_ -replace '(\\+)$','$1$1')+'"'
  }) -join ' '
  $script:taskMode=$mode
  $script:job=[Diagnostics.Process]::Start($info)
  $script:outTask=$script:job.StandardOutput.ReadToEndAsync()
  $script:errTask=$script:job.StandardError.ReadToEndAsync()
  (Ui Modes).IsEnabled=$false
  Say $(if($mode -in 'OAuth','Publish'){'请在浏览器完成 Supabase 授权。等待官方回调…'}else{'正在核对项目和连接，请稍候…'})
  $timer.Start()
}
$timer.Add_Tick({
  if(!$script:job.HasExited){return}
  $timer.Stop()
  try{
    if($script:job.ExitCode -ne 0){
      if($script:taskMode -in 'SaveDb','TestDb'){Say '数据库连接失败，原配置未更改。核对 Host、密码、网络与 TLS 证书。'}
      elseif($script:errTask.Result -match '已有同名函数'){Say '已有不同版本的同名函数，已停止。请先比对云端入口。'}
      else{Say '操作未完成。请核对授权、项目权限、网络及云端状态。'}
    }elseif($script:taskMode -eq 'SaveDb'){
      [Environment]::SetEnvironmentVariable('AIGE_DATABASE_URL',$script:job.StartInfo.EnvironmentVariables['AIGE_DATABASE_URL'],'User')
      Say '连接通过，已保存到 Windows 用户变量。请重启自托管服务。'
    }elseif($script:taskMode -eq 'TestDb'){Say '数据库只读测试通过，尚未保存。'}
    elseif($script:taskMode -in 'Deploy','Publish'){Say '已完成部署核对和游戏服务健康检查。'}
    else{Say '只读检查通过，项目、迁移和函数列表可访问。未做部署。'}
  }catch{Say '未能完成操作，请检查 Windows 用户变量设置。'}
  finally{
    $script:job.Dispose();$script:job=$null;$script:errTask=$null;$script:outTask=$null
    (Ui Modes).IsEnabled=$true
  }
})
foreach($name in 'Check','Deploy','OAuth','Publish','TestDb','SaveDb'){
  (Ui $name).Add_Click({param($sender,$eventArgs)
    try{Run-Cloud $sender.Name}catch{Say '无法启动山雀云，请检查引擎安装及本机权限。'}
  })
}
if($LayoutCheck){
  $win.Measure([Windows.Size]::new(664,730))
  $win.Arrange([Windows.Rect]::new(0,0,664,730))
  if((Ui Modes).Items.Count -ne 3 -or !(Ui Check).IsEnabled){throw 'Invalid layout'}
  Write-Output 'layout ok'
  return
}
$win.Add_ContentRendered({
  if(!$script:ready){$script:ready=$true;[Console]::WriteLine('ready');$win.Activate() | Out-Null}
})
[void]$win.ShowDialog()
