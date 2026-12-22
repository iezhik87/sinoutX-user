# PowerShell 7.2+. Only synthetic credentials and loopback servers.
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
  $key=[System.Security.Cryptography.RSA]::Create(2048)
  $csr=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=imap.example.com',$key,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $san=[System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
  $san.AddDnsName("imap.example.com")
  $san.AddDnsName("smtp.example.com")
  $csr.CertificateExtensions.Add($san.Build())
  $cert=$csr.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddHours(1))
  $env:TEST_MAIL_CERT=$cert.ExportCertificatePem()
  $env:TEST_MAIL_KEY=$key.ExportPkcs8PrivateKeyPem()
  node --import tsx --test scripts/mail-transport-test.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Mail transport tests failed' }
} finally {
  Remove-Item Env:TEST_MAIL_KEY, Env:TEST_MAIL_CERT -ErrorAction SilentlyContinue
  if ($cert) { $cert.Dispose() }
  if ($key) { $key.Dispose() }
  Pop-Location
}
