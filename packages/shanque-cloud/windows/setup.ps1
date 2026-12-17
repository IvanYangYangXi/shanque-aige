param([switch]$LayoutCheck)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
$cfg=$env:AIGE_SETUP_OPTIONS | ConvertFrom-Json
$env:AIGE_SETUP_OPTIONS=$null
if($cfg.ref -cnotmatch '^[a-z0-9]{20}$'){throw 'Invalid project'}
$project='https://supabase.com/dashboard/project/'+$cfg.ref
$win=[Windows.Markup.XamlReader]::Parse(@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="山雀云 · 连接 Supabase" Width="466" MinWidth="416" MaxHeight="700" SizeToContent="Height" WindowStartupLocation="CenterScreen" Background="#F7F9FA" FontFamily="Microsoft YaHei UI" FontSize="14" Foreground="#183848">
<Window.Resources>
  <Style TargetType="Button">
    <Setter Property="Padding" Value="11,7"/><Setter Property="Margin" Value="0,4,7,4"/>
    <Setter Property="Background" Value="#E0F0ED"/><Setter Property="Foreground" Value="#125B57"/>
    <Setter Property="BorderThickness" Value="0"/><Setter Property="Cursor" Value="Hand"/>
  </Style>
  <Style TargetType="TextBlock"><Setter Property="TextWrapping" Value="Wrap"/><Setter Property="Margin" Value="0,4"/><Setter Property="LineHeight" Value="21"/></Style>
  <Style TargetType="Expander"><Setter Property="Margin" Value="0,7"/></Style>
</Window.Resources>
<ScrollViewer VerticalScrollBarVisibility="Auto">
 <StackPanel Margin="26,20,26,16">
  <TextBlock Text="连接 Supabase 数据库" FontWeight="Bold" FontSize="21" LineHeight="30"/>
  <TextBlock Name="Project" Foreground="#51707D" FontSize="12"/>
  <StackPanel Name="Modes">
   <Border Name="Pool" Visibility="Collapsed" Background="#E9F1F4" Padding="12,8" CornerRadius="6" Margin="0,8">
    <StackPanel>
     <TextBlock FontSize="13" Text="当前网络需要连接池。首次请在官网选择 Session pooler，复制 Host，再点「粘贴地址」。"/>
     <WrapPanel><Button Name="Connect" Content="打开官网 ↗"/><Button Name="Paste" Content="粘贴地址"/></WrapPanel>
    </StackPanel>
   </Border>
   <TextBlock Name="PasswordLabel" Text="数据库密码" Margin="0,15,0,6" FontWeight="SemiBold"/>
   <PasswordBox Name="DbPassword" Padding="10,9" FontSize="16" Background="White" BorderBrush="#B9CAD0" MaxLength="512"/>
   <TextBlock Name="Help" Text="连接成功后保存到本机用户环境变量。" FontSize="12" Foreground="#55717C" Margin="0,7,0,10"/>
   <Button Name="SaveDb" Background="#116A64" Foreground="White" Content="连接并保存" Height="41" Margin="0,3" IsDefault="True" FontWeight="SemiBold"/>
   <Button Name="TestDb" Background="#116A64" Foreground="White" Content="测试连接" Height="41" Margin="0,3" Visibility="Collapsed"/>
  </StackPanel>
  <TextBlock Name="Status" Foreground="#116A64" FontSize="13" Visibility="Collapsed" Margin="0,10,0,2"/>
  <Expander Name="More" Header="更多选项" Foreground="#466572" Margin="0,15,0,0">
   <StackPanel Margin="4,5">
    <Expander Header="数据库地址">
     <StackPanel>
      <TextBlock Text="自动使用 5432 端口，仅支持本项目直连或 Session pooler。" FontSize="12"/>
      <TextBox Name="HostName" Padding="7" MaxLength="150"/>
      <WrapPanel><Button Name="Direct" Content="恢复直连"/><Button Name="PoolLink" Content="获取连接池地址 ↗"/></WrapPanel>
     </StackPanel>
    </Expander>
    <Expander Header="管理线上服务">
     <StackPanel>
      <TextBlock Name="Scope" FontSize="12"/>
      <TextBlock Name="Origin" FontSize="12"/>
      <TextBlock Text="数据库密码不能部署云函数。请选择一种管理方式。" FontSize="13"/>
      <TextBlock Text="环境变量 · 日常管理" FontWeight="SemiBold"/>
      <TextBlock FontSize="12" Text="在 Windows 用户变量中设置 SUPABASE_ACCESS_TOKEN，然后点只读检查。"/>
      <WrapPanel><Button Name="Tokens" Content="个人令牌 ↗"/><Button Name="Env" Content="Windows 环境变量"/></WrapPanel>
      <WrapPanel><Button Name="Check" Content="只读检查"/><Button Name="Deploy" Content="核对并部署"/></WrapPanel>
      <TextBlock Text="浏览器 OAuth · 临时授权" FontWeight="SemiBold"/>
      <WrapPanel><Button Name="OAuth" Content="授权检查"/><Button Name="Publish" Content="授权部署"/><Button Name="Copy" Content="复制 MCP 地址"/></WrapPanel>
     </StackPanel>
    </Expander>
    <Expander Header="玩家注册邮件">
     <StackPanel>
      <TextBlock Text="使用默认链接时，在 Redirect URLs 添加确认页，核对 Site URL 后重发邮件。" FontSize="13"/>
      <TextBox Name="ReturnUrl" IsReadOnly="True" TextWrapping="Wrap" Padding="7" FontSize="12"/>
      <WrapPanel><Button Name="CopyReturn" Content="复制确认页"/><Button Name="Urls" Content="URL 配置 ↗"/><Button Name="Template" Content="邮件模板 ↗"/></WrapPanel>
     </StackPanel>
    </Expander>
   </StackPanel>
  </Expander>
 </StackPanel>
</ScrollViewer>
</Window>
'@)
function Ui($name){$win.FindName($name)}
function Say($text){
  (Ui Status).Text=$text
  (Ui Status).Visibility=if($text){'Visible'}else{'Collapsed'}
}
$win.MaxHeight=[Math]::Min(700,[Windows.SystemParameters]::WorkArea.Height-32)
$direct='db.'+$cfg.ref+'.supabase.co'
$poolPattern='^[a-z0-9-]+\.pooler\.supabase\.com$'
(Ui Project).Text='项目  ·  '+$cfg.ref
(Ui Scope).Text=($cfg.dirs | ForEach-Object {Split-Path -Leaf $_}) -join '、'
(Ui Origin).Text=if($cfg.origin){$cfg.origin}else{'部署时请从编辑器指定游戏站点。'}
(Ui HostName).Text=$direct
if($cfg.returnUrl){(Ui ReturnUrl).Text=$cfg.returnUrl}
else{(Ui ReturnUrl).Visibility='Collapsed';(Ui CopyReturn).Visibility='Collapsed'}
if($cfg.readOnly -or !$cfg.origin){
  foreach($n in 'Deploy','Publish'){(Ui $n).Visibility='Collapsed'}
}
if($cfg.readOnly){
  (Ui SaveDb).Visibility='Collapsed';(Ui SaveDb).IsDefault=$false
  (Ui TestDb).Visibility='Visible';(Ui TestDb).IsDefault=$true
  (Ui Help).Text='只测试连接，不保存。'
}
function Use-Pool([string]$value){
  $value=$value.Trim().ToLowerInvariant()
  if($value -match '^postgres(?:ql)?://postgres\.([a-z0-9]{20})(?::[^@/\s]*)?@([a-z0-9-]+\.pooler\.supabase\.com):5432/postgres(?:\?[^#]*)?$'){
    if($Matches[1] -ne $cfg.ref){return $false}
    $value=$Matches[2]
  }
  if($value -cnotmatch $poolPattern){return $false}
  (Ui HostName).Text=$value
  (Ui Pool).Visibility='Collapsed'
  return $true
}
function Find-Pool {
  if($LayoutCheck){return $false}
  $pat=[Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN','User')
  if(!$pat){$pat=$env:SUPABASE_ACCESS_TOKEN}
  if(!$pat -or $pat -cnotmatch '^sbp_[a-zA-Z0-9_-]+$'){return $false}
  try{
    $url='https://api.supabase.com/v1/projects/'+$cfg.ref+'/config/database/pooler'
    $rows=Invoke-RestMethod -Method Get -Uri $url -Headers @{Authorization=('Bearer '+$pat)} -TimeoutSec 4 -MaximumRedirection 0 -ErrorAction Stop
    foreach($row in $rows){
      if($row.database_type -eq 'PRIMARY' -and $row.pool_mode -eq 'session' -and $row.db_port -eq 5432 -and $row.db_name -eq 'postgres'){
        if(Use-Pool $row.db_host){return $true}
        if(Use-Pool $row.connection_string){return $true}
      }
    }
  }catch{}
  return $false
}
function Show-Pool{
  if(!(Find-Pool)){(Ui Pool).Visibility='Visible'}
}
$stored=$null
if(!$LayoutCheck){
  $existing=[Environment]::GetEnvironmentVariable('AIGE_DATABASE_URL','User')
  if(!$existing){$existing=$env:AIGE_DATABASE_URL}
  if($existing){
    if(!$cfg.readOnly){(Ui Help).Text='连接成功后会替换本机原有的数据库环境变量。'}
    try{
      $url=[Uri]$existing
      $userPart=$url.UserInfo.Split(':')[0]
      if($url.Scheme -in 'postgresql','postgres' -and $url.Port -eq 5432 -and $url.AbsolutePath -eq '/postgres' -and $url.Query -eq '?sslmode=verify-full' -and
         (($url.Host -eq $direct -and $userPart -eq 'postgres') -or ($userPart -eq ('postgres.'+$cfg.ref) -and $url.Host -cmatch $poolPattern))){
        $stored=$url
        (Ui HostName).Text=$stored.Host
        (Ui PasswordLabel).Text='数据库密码（留空沿用已保存密码）'
      }
    }catch{}
  }
}
if($cfg.poolHost){[void](Use-Pool $cfg.poolHost)}
if(!$cfg.direct -and (Ui HostName).Text -eq $direct){Show-Pool}
(Ui Paste).Add_Click({
  try{
    if(Use-Pool ([Windows.Clipboard]::GetText())){
      Say '已识别连接池地址。';[void](Ui DbPassword).Focus()
    }else{Say '请复制本项目 Session pooler 的 Host 或 URI（5432）。'}
  }catch{Say '未能读取剪贴板，请重新复制 Host。'}
})
(Ui Direct).Add_Click({(Ui HostName).Text=$direct;(Ui Pool).Visibility='Collapsed';Say ''})
(Ui PoolLink).Add_Click({(Ui Pool).Visibility='Visible';Start-Process ($project+'?showConnect=true')})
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
    if($hostname -eq $direct -and (Ui Pool).Visibility -eq 'Visible'){Say '请先粘贴 Session pooler 地址，或在更多选项中恢复直连。';return}
    if((Ui DbPassword).Password.Length){$pw=[Uri]::EscapeDataString((Ui DbPassword).Password)}
    elseif($stored){$pw=$stored.UserInfo.Substring($stored.UserInfo.IndexOf(':')+1)}
    else{Say '请输入数据库密码。';return}
    $info.EnvironmentVariables['AIGE_DATABASE_URL']='postgresql://'+$user+':'+$pw+'@'+$hostname+':5432/postgres?sslmode=verify-full'
    $options+=@('db-check','--ref',$cfg.ref)
  }else{
    $options+=@('authorize')+@($cfg.dirs)+@('--ref',$cfg.ref)
    if($cfg.origin){$options+=@('--origin',$cfg.origin)}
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
  (Ui Modes).IsEnabled=$false;(Ui More).IsEnabled=$false
  Say $(if($mode -in 'OAuth','Publish'){'请在浏览器完成 Supabase 授权。等待官方回调…'}else{'正在核对项目和连接，请稍候…'})
  $timer.Start()
}
$timer.Add_Tick({
  if(!$script:job.HasExited){return}
  $timer.Stop()
  try{
    if($script:job.ExitCode -ne 0){
      if($script:taskMode -in 'SaveDb','TestDb'){
        if($script:errTask.Result -match '数据库密码不正确'){
          (Ui DbPassword).Clear();Say '密码不正确，请输入创建项目时设置的数据库密码。'
        }elseif((Ui HostName).Text -eq $direct -and $script:errTask.Result -match '数据库地址不可达'){
          Show-Pool
          Say $(if((Ui Pool).Visibility -eq 'Visible'){'直连不可用，请粘贴连接池地址。'}else{'已切换为连接池，请再点一次连接。'})
        }elseif($script:errTask.Result -match '\[(DB_[A-Z]+)\]'){
          switch($Matches[1]){
            'DB_TLS' {Say '数据库证书校验失败。请检查系统时间和连接池地址。'}
            'DB_POOL' {(Ui Pool).Visibility='Visible';Say '连接池与项目不匹配，请重新粘贴当前项目的 Session pooler 地址。'}
            'DB_LIMIT' {Say '数据库暂时限制连接，请稍后再试。'}
            'DB_CAPACITY' {Say '连接池已满，请先关闭不用的数据库连接。'}
            'DB_DNS' {Say '主机名解析失败。请检查网络和连接池地址。'}
            'DB_NETWORK' {Say '无法连接数据库。请检查网络是否允许访问 5432 端口。'}
            default {Say '数据库检查未通过，请查看 Supabase 项目运行状态。'}
          }
        }else{Say '连接检查未完成。请检查引擎安装和数据库设置。'}
      }
      elseif($script:errTask.Result -match '已有同名函数'){Say '已有不同版本的同名函数，已停止。请先比对云端入口。'}
      else{Say '操作未完成。请核对授权、项目权限、网络及云端状态。'}
    }elseif($script:taskMode -eq 'SaveDb'){
      [Environment]::SetEnvironmentVariable('AIGE_DATABASE_URL',$script:job.StartInfo.EnvironmentVariables['AIGE_DATABASE_URL'],'User')
      $script:stored=[Uri]$script:job.StartInfo.EnvironmentVariables['AIGE_DATABASE_URL']
      (Ui DbPassword).Clear()
      (Ui PasswordLabel).Text='数据库密码（留空沿用已保存密码）'
      Say '已连接并保存。重启自托管服务后生效。'
    }elseif($script:taskMode -eq 'TestDb'){Say '数据库只读测试通过，尚未保存。'}
    elseif($script:taskMode -in 'Deploy','Publish'){Say '已完成部署核对和游戏服务健康检查。'}
    else{Say '只读检查通过，项目、迁移和函数列表可访问。未做部署。'}
  }catch{Say '未能完成操作，请检查 Windows 用户变量设置。'}
  finally{
    $script:job.StartInfo.EnvironmentVariables.Clear()
    $script:job.Dispose();$script:job=$null;$script:errTask=$null;$script:outTask=$null
    (Ui Modes).IsEnabled=$true;(Ui More).IsEnabled=$true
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
  if((Ui More).IsExpanded -or (Ui DbPassword).Visibility -ne 'Visible'){throw 'Invalid layout'}
  Write-Output 'layout ok'
  return
}
$win.Add_ContentRendered({
  if(!$script:ready){$script:ready=$true;[Console]::WriteLine('ready');$win.Activate() | Out-Null;[void](Ui DbPassword).Focus()}
})
[void]$win.ShowDialog()
