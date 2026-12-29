terraform {
  required_version = ">= 1.5"
  required_providers {
    azurerm = { source = "hashicorp/azurerm", version = "~> 4.0" }
  }
}

provider "azurerm" {
  features {}
}

# --- Variables ---

variable "location" {
  type    = string
  default = "eastus"
}

variable "vm_size" {
  type    = string
  default = "Standard_B2s"
}

variable "storage_gb" {
  type    = number
  default = 100
  description = "Size of the data disk in GB"
}

variable "admin_username" {
  type    = string
  default = "azureuser"
}

variable "ssh_public_key_path" {
  type        = string
  description = "Path to the SSH public key file (e.g. ~/.ssh/id_rsa.pub)"
}

variable "domain" {
  type    = string
  default = ""
  description = "FQDN to point at this Jet. Leave empty to use the Azure public IP DNS label or managed safecloud.network name."
}

variable "dns_label" {
  type    = string
  default = "safecloud-jet"
  description = "Azure public IP DNS label — creates <label>.<region>.cloudapp.azure.com"
}

variable "safecloud_version" {
  type    = string
  default = "5.5.0"
}

variable "registrar_url" {
  type    = string
  default = ""
}

variable "registrar_key" {
  type    = string
  default = ""
}

# --- Resource group ---

resource "azurerm_resource_group" "jet" {
  name     = "safecloud-jet-rg"
  location = var.location
}

# --- Network ---

resource "azurerm_virtual_network" "jet" {
  name                = "safecloud-jet-vnet"
  address_space       = ["10.0.0.0/16"]
  location            = azurerm_resource_group.jet.location
  resource_group_name = azurerm_resource_group.jet.name
}

resource "azurerm_subnet" "jet" {
  name                 = "safecloud-jet-subnet"
  resource_group_name  = azurerm_resource_group.jet.name
  virtual_network_name = azurerm_virtual_network.jet.name
  address_prefixes     = ["10.0.1.0/24"]
}

resource "azurerm_public_ip" "jet" {
  name                = "safecloud-jet-ip"
  location            = azurerm_resource_group.jet.location
  resource_group_name = azurerm_resource_group.jet.name
  allocation_method   = "Static"
  sku                 = "Standard"
  domain_name_label   = var.dns_label
}

resource "azurerm_network_security_group" "jet" {
  name                = "safecloud-jet-nsg"
  location            = azurerm_resource_group.jet.location
  resource_group_name = azurerm_resource_group.jet.name

  security_rule {
    name                       = "SSH"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "22"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "HTTP"
    priority                   = 110
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "80"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }

  security_rule {
    name                       = "HTTPS"
    priority                   = 120
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_range     = "443"
    source_address_prefix      = "*"
    destination_address_prefix = "*"
  }
}

resource "azurerm_network_interface" "jet" {
  name                = "safecloud-jet-nic"
  location            = azurerm_resource_group.jet.location
  resource_group_name = azurerm_resource_group.jet.name

  ip_configuration {
    name                          = "primary"
    subnet_id                     = azurerm_subnet.jet.id
    private_ip_address_allocation = "Dynamic"
    public_ip_address_id          = azurerm_public_ip.jet.id
  }
}

resource "azurerm_network_interface_security_group_association" "jet" {
  network_interface_id      = azurerm_network_interface.jet.id
  network_security_group_id = azurerm_network_security_group.jet.id
}

# --- VM ---

resource "azurerm_linux_virtual_machine" "jet" {
  name                            = "safecloud-jet"
  location                        = azurerm_resource_group.jet.location
  resource_group_name             = azurerm_resource_group.jet.name
  size                            = var.vm_size
  admin_username                  = var.admin_username
  network_interface_ids           = [azurerm_network_interface.jet.id]
  disable_password_authentication = true

  admin_ssh_key {
    username   = var.admin_username
    public_key = file(var.ssh_public_key_path)
  }

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "StandardSSD_LRS"
    disk_size_gb         = 30
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  custom_data = base64encode(templatefile("${path.module}/cloud-init.yml.tpl", {
    safecloud_version = var.safecloud_version
    domain            = var.domain
    registrar_url     = var.registrar_url
    registrar_key     = var.registrar_key
  }))
}

# --- Data disk ---

resource "azurerm_managed_disk" "data" {
  name                 = "safecloud-jet-data"
  location             = azurerm_resource_group.jet.location
  resource_group_name  = azurerm_resource_group.jet.name
  storage_account_type = "StandardSSD_LRS"
  create_option        = "Empty"
  disk_size_gb         = var.storage_gb
}

resource "azurerm_virtual_machine_data_disk_attachment" "data" {
  managed_disk_id    = azurerm_managed_disk.data.id
  virtual_machine_id = azurerm_linux_virtual_machine.jet.id
  lun                = 0
  caching            = "None"
}

# --- Outputs ---

output "public_ip" {
  value = azurerm_public_ip.jet.ip_address
}

output "fqdn" {
  value = azurerm_public_ip.jet.fqdn
}

output "ssh" {
  value = "ssh ${var.admin_username}@${azurerm_public_ip.jet.ip_address}"
}

output "jet_url" {
  value = var.domain != "" ? "https://${var.domain}" : "https://${azurerm_public_ip.jet.fqdn}"
}
